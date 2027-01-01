import React, { useState, useEffect } from 'react';
import { useI18n } from '../lib/i18n';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { motion } from 'motion/react';
import { 
  User, 
  Phone, 
  Mail, 
  Calendar, 
  Heart, 
  MapPin, 
  Landmark, 
  Building, 
  Lock, 
  ShieldCheck, 
  ArrowRight, 
  ArrowLeft, 
  CreditCard, 
  CheckCircle2, 
  FileText,
  QrCode,
  Copy,
  AlertTriangle,
  Building2,
  Smartphone,
  Loader2
} from 'lucide-react';
import { DISTRICTS, CONSTITUENCIES, BLOOD_GROUPS } from '@/src/constants';
import { INDIA_STATES, getIndiaDistricts, getIndiaAssemblies } from '@/src/data/indiaLocations';
import { normalizeDistrictCode } from '../lib/districtUtils';
import Logo from '../Logo';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { Checkbox } from '@/components/ui/checkbox';
import { auth, db } from '../lib/firebase';
import { collection, query, where, getDocs, limit } from 'firebase/firestore';
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { processRazorpayPayment } from '../lib/razorpay';
import { withAuthRetry, isNetworkAuthError, NETWORK_ERROR_MESSAGE_ML } from '../lib/authRetry';
import { subscribeToOrgSettings, OrgSettings, defaultSettings } from '../lib/cms';
import { getUpiQrImageUrl, HCRS_OFFICIAL_UPI_ID, HCRS_OFFICIAL_UPI_NAME, HCRS_OFFICIAL_MERCHANT_QR_IMAGE_URL } from '../lib/upi';

const formSchema = z.object({
  name: z.string().min(2, 'Name is required / പൂർണ്ണമായ പേര് നൽകുക'),
  mobile: z.string().regex(/^\d{10}$/, 'Enter 10-digit mobile number / 10 അക്ക മെബൈൽ നമ്പർ നൽകുക'),
  email: z.string().email('Enter valid email / സാധുവായ ഇമെയിൽ നൽകുക').or(z.literal('')),
  dob: z.string().optional().or(z.literal('')),
  gender: z.string().min(1, 'Select gender / ലിംഗം തിരഞ്ഞെടുക്കുക'),
  bloodGroup: z.string().min(1, 'Select blood group / രക്തഗ്രൂപ്പ് തിരഞ്ഞെടുക്കുക'),
  address: z.string().min(3, 'Address is required / മേൽവിലാസം നൽകുക'),
  postOffice: z.string().min(2, 'Post office is required / പോസ്റ്റ് ഓഫീസ് നൽകുക'),
  pincode: z.string().regex(/^\d{6}$/, 'Enter 6-digit PIN code / 6 അക്ക പിൻകോഡ് നൽകുക'),
  state: z.string().min(1, 'Select state / സ്റ്റേറ്റ് തിരഞ്ഞെടുക്കുക'),
  district: z.string().min(1, 'Select district / ജില്ല തിരഞ്ഞെടുക്കുക'),
  assemblyConstituency: z.string().min(1, 'Assembly constituency is required / മണ്ഡലം തിരഞ്ഞെടുക്കുക'),
  sponsorName: z.string().optional().or(z.literal('')),
  sponsorMobile: z.string().refine(val => !val || /^\d{10}$/.test(val), {
    message: 'Enter valid 10-digit Leader / Sponsor Mobile / 10 അക്ക ലീഡറുടെ മൊബൈൽ നമ്പർ നൽകുക'
  }).optional().or(z.literal('')),
  pin: z.string().min(6, 'Enter at least 6 characters for login password / കുറഞ്ഞത് 6 അക്ക പാസ്‌വേഡ് നൽകുക'),
});

type FormValues = z.infer<typeof formSchema>;

interface RegistrationFormProps {
  onSubmit: (values: any) => void | Promise<void>;
  districtQuotas?: Record<string, number>;
  districtQuotasUsed?: Record<string, number>;
  initialMobile?: string;
  orgSettings?: OrgSettings;
}

export default function RegistrationForm({ 
  onSubmit, 
  districtQuotas = {}, 
  districtQuotasUsed = {}, 
  initialMobile,
  orgSettings: propOrgSettings
}: RegistrationFormProps) {
  const { t } = useI18n();
  const registrationStartRef = React.useRef<HTMLDivElement>(null);
  const [step, setStep] = React.useState<'details' | 'payment'>('details');
  const [agreeAdhoc, setAgreeAdhoc] = React.useState(false);
  const [isProcessingRazorpay, setIsProcessingRazorpay] = React.useState(false);
  const [paymentProgress, setPaymentProgress] = React.useState('');
  const [isSubmittingQr, setIsSubmittingQr] = React.useState(false);
  
  // Settings & Payment State
  const [orgSettings, setOrgSettings] = useState<OrgSettings>(propOrgSettings || defaultSettings);
  const [activePaymentMethod, setActivePaymentMethod] = useState<'razorpay' | 'qrcode'>('qrcode');
  const [qrTransactionId, setQrTransactionId] = useState('');
  const [qrPaymentDate, setQrPaymentDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [qrPaymentTime, setQrPaymentTime] = useState(() => new Date().toTimeString().split(' ')[0].substring(0, 5));

  // Sponsor Auto-Lookup state
  const [sponsorLookupStatus, setSponsorLookupStatus] = useState<{
    loading: boolean;
    verified: boolean;
    name: string;
    membershipId?: string;
  } | null>(null);

  const [settingsLoaded, setSettingsLoaded] = useState<boolean>(!!propOrgSettings);

  useEffect(() => {
    // On a slow/weak network the settings document can take a while. Never show
    // the "payment unavailable" notice until we have really heard back (or 10s passed).
    const giveUp = window.setTimeout(() => setSettingsLoaded(true), 10000);
    const unsubscribe = subscribeToOrgSettings((settings) => {
      setOrgSettings(settings);
      setSettingsLoaded(true);
    });
    return () => { window.clearTimeout(giveUp); unsubscribe(); };
  }, []);

  // The parent view enters with a 700ms animation. Scroll once after mount and
  // once after that animation settles so mobile browsers cannot restore the
  // decorative header to the top of the viewport.
  useEffect(() => {
    const scrollToForm = () => {
      registrationStartRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' });
    };
    const frame = window.requestAnimationFrame(scrollToForm);
    const settledFrame = window.setTimeout(scrollToForm, 750);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(settledFrame);
    };
  }, [step]);

  // While account check / Razorpay payment / membership saving is running, do not let
  // the person leave: closing the tab, browser Back or hardware Back mid-way is what
  // leaves half-finished registrations and "paid but not saved" cases.
  useEffect(() => {
    if (!isProcessingRazorpay) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
      return '';
    };
    let lastWarn = 0;
    const onPopState = () => {
      window.history.pushState({ hcrsPaymentLock: true }, '', window.location.href);
      if (Date.now() - lastWarn > 3000) {
        lastWarn = Date.now();
        toast.warning('പേയ്‌മെന്റ് പ്രോസസ്സ് ചെയ്യുകയാണ്. പൂർത്തിയാകുന്നതുവരെ ബാക്ക് പോകരുത് / പേജ് അടയ്ക്കരുത്. (Payment in progress – please wait, do not go back.)', { duration: 6000 });
      }
    };
    window.history.pushState({ hcrsPaymentLock: true }, '', window.location.href);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('popstate', onPopState);
    };
  }, [isProcessingRazorpay]);

  const razorpayEnabled = orgSettings?.razorpayEnabled ?? false;
  // Temporarily hard-disabled because the bank-issued merchant QR is inactive.
  // Keep this independent from Firestore settings so a stale remote flag cannot
  // expose a payment route that is known to fail.
  const qrCodePaymentEnabled = false;
  const regFee = orgSettings?.registrationFee || 200;

  // Auto set active payment method when settings change
  useEffect(() => {
    if (razorpayEnabled && !qrCodePaymentEnabled) {
      setActivePaymentMethod('razorpay');
    } else if (!razorpayEnabled && qrCodePaymentEnabled) {
      setActivePaymentMethod('qrcode');
    } else if (razorpayEnabled && qrCodePaymentEnabled) {
      setActivePaymentMethod('qrcode'); // Default to reliable QR while Razorpay pending
    }
  }, [razorpayEnabled, qrCodePaymentEnabled]);

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      name: '',
      mobile: initialMobile || '',
      email: '',
      dob: '',
      gender: '',
      bloodGroup: '',
      address: '',
      postOffice: '',
      pincode: '',
      state: 'Kerala',
      district: '',
      assemblyConstituency: '',
      sponsorName: '',
      sponsorMobile: '',
      pin: '123456',
    },
  });

  // Auto-detect district from URL query parameters (distinct district links)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const rawDist = params.get('district') || params.get('d') || params.get('dist');
    if (rawDist) {
      const matchedCode = normalizeDistrictCode(rawDist);
      if (matchedCode && DISTRICTS.some(d => d.code === matchedCode)) {
        form.setValue('district', matchedCode, { shouldValidate: true });
        const mandalams = CONSTITUENCIES[matchedCode];
        if (mandalams && mandalams.length > 0) {
          form.setValue('assemblyConstituency', mandalams[0], { shouldValidate: true });
        }
      }
    }
  }, [form]);

  // Watch sponsorMobile for auto-verifying existing member leaders
  const watchedSponsorMobile = form.watch('sponsorMobile');
  useEffect(() => {
    const cleanSponsor = (watchedSponsorMobile || '').replace(/\D/g, '').slice(-10);
    if (cleanSponsor.length === 10) {
      let isMounted = true;
      setSponsorLookupStatus({ loading: true, verified: false, name: '' });
      const usersRef = collection(db, 'users');
      const q = query(usersRef, where('mobile', '==', cleanSponsor), limit(1));
      getDocs(q).then((snap) => {
        if (!isMounted) return;
        if (!snap.empty) {
          const sponsorDoc = snap.docs[0].data();
          const sName = sponsorDoc.name || '';
          const sId = sponsorDoc.membershipId || '';
          setSponsorLookupStatus({ loading: false, verified: true, name: sName, membershipId: sId });
          const currentSponsorName = form.getValues('sponsorName');
          if (!currentSponsorName || currentSponsorName.trim() === '') {
            form.setValue('sponsorName', sName, { shouldValidate: true });
          }
        } else {
          setSponsorLookupStatus({ loading: false, verified: false, name: '' });
        }
      }).catch((err) => {
        console.warn('Sponsor lookup check error:', err);
        if (isMounted) setSponsorLookupStatus(null);
      });
      return () => {
        isMounted = false;
      };
    } else {
      setSponsorLookupStatus(null);
    }
  }, [watchedSponsorMobile, form]);

  const selectedState = form.watch('state');
  const district = form.watch('district');
  const availableDistricts = selectedState === 'Kerala'
    ? DISTRICTS.map(item => ({ value: item.code, label: item.name }))
    : getIndiaDistricts(selectedState).map(name => ({ value: name, label: name }));
  const selectedDistrictName = selectedState === 'Kerala'
    ? (DISTRICTS.find(item => item.code === district)?.name || district)
    : district;
  const availableConstituencies = selectedState === 'Kerala'
    ? (CONSTITUENCIES[district] || [])
    : getIndiaAssemblies(selectedState, selectedDistrictName);

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    toast.success(`${label} copied to clipboard!`);
  };

  const handleRazorpayRegistration = async () => {
    if (isProcessingRazorpay) return;
    setIsProcessingRazorpay(true);
    setPaymentProgress('രജിസ്ട്രേഷൻ വിവരങ്ങൾ പരിശോധിക്കുന്നു...');
    const progressToast = toast.loading('രജിസ്ട്രേഷൻ വിവരങ്ങൾ പരിശോധിക്കുന്നു...');
    let submittedToApp = false;
    let paymentFailed = false;
    const formVals = form.getValues();
    try {
      const valid = await form.trigger();
      if (!valid) throw new Error('Please complete all required registration details before payment.');
      // Firebase Auth may emit an auth-state event before payment and the full
      // member record exist. Keep legacy profile routing paused until the App
      // finishes saving this registration.
      sessionStorage.setItem('hcrs_registration_in_progress', 'true');
      setPaymentProgress('അക്കൗണ്ട് സുരക്ഷിതമായി പരിശോധിക്കുന്നു...');
      toast.loading('അക്കൗണ്ട് സുരക്ഷിതമായി പരിശോധിക്കുന്നു...', { id: progressToast });
      const cleanMobile = formVals.mobile.replace(/\D/g, '').slice(-10);
      const authEmail = `${cleanMobile}@hcrs.society`; // Auth identity is mobile-based; contact email remains profile data.
      let registrationUser = auth.currentUser;
      if (!registrationUser || registrationUser.email?.toLowerCase() !== authEmail) {
        if (registrationUser) await signOut(auth);
        try {
          registrationUser = (await withAuthRetry(() => createUserWithEmailAndPassword(auth, authEmail, formVals.pin))).user;
        } catch (authError: any) {
          if (authError?.code !== 'auth/email-already-in-use') throw authError;
          try {
            registrationUser = (await withAuthRetry(() => signInWithEmailAndPassword(auth, authEmail, formVals.pin))).user;
          } catch (existingAccountError: any) {
            if (existingAccountError?.code === 'auth/invalid-credential' ||
                existingAccountError?.code === 'auth/wrong-password') {
              // A login can be left behind by an earlier attempt that never reached
              // payment (no membership exists yet). Let the server re-issue the PIN
              // typed now for such an unpaid, unfinished account; real members are refused.
              setPaymentProgress('മുൻപത്തെ പൂർത്തിയാകാത്ത രജിസ്ട്രേഷൻ പരിശോധിക്കുന്നു...');
              const reclaimResponse = await fetch('/api/registration/reclaim-orphan', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mobile: cleanMobile, pin: formVals.pin })
              });
              const reclaim: any = await reclaimResponse.json().catch(() => ({}));
              if (reclaimResponse.status === 409 && reclaim.status === 'member') {
                throw new Error('ഈ മൊബൈൽ നമ്പർ ഇതിനകം രജിസ്റ്റർ ചെയ്ത അംഗത്തിന്റേതാണ്. ദയവായി ലോഗിൻ ചെയ്യുക. (Already a member – please Login.)');
              }
              if (!reclaimResponse.ok || reclaim.status !== 'reset') {
                throw new Error(reclaim.error || 'ഈ നമ്പറിൽ പൂർത്തിയാകാത്ത ഒരു രജിസ്ട്രേഷൻ ഉണ്ട്. മുമ്പ് ഉപയോഗിച്ച PIN നൽകുക, അല്ലെങ്കിൽ 10 മിനിറ്റ് കഴിഞ്ഞ് ശ്രമിക്കുക. ഈ ഘട്ടത്തിൽ പേയ്‌മെന്റ് ആരംഭിച്ചിട്ടില്ല.');
              }
              registrationUser = (await withAuthRetry(() => signInWithEmailAndPassword(auth, authEmail, formVals.pin))).user;
            } else {
              throw existingAccountError;
            }
          }
        }
      }
      const idToken = await registrationUser.getIdToken();
      setPaymentProgress('രജിസ്ട്രേഷൻ സുരക്ഷിതമായി തയ്യാറാക്കുന്നു...');
      toast.loading('രജിസ്ട്രേഷൻ സുരക്ഷിതമായി തയ്യാറാക്കുന്നു...', { id: progressToast });
      const prepareResponse = await fetch('/api/registration/prepare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ profile: formVals })
      });
      const prepared = await prepareResponse.json().catch(() => ({}));
      if (!prepareResponse.ok || !prepared.success) throw new Error(prepared.error || 'Could not prepare a recoverable registration.');

      // Before opening a new checkout, recover one safely matched captured ₹200
      // payment for this authenticated profile. This prevents a second charge.
      setPaymentProgress('പേയ്‌മെന്റ് നടപടികൾ സുരക്ഷിതമായി തയ്യാറാക്കുന്നു...');
      toast.loading('പേയ്‌മെന്റ് നടപടികൾ സുരക്ഷിതമായി തയ്യാറാക്കുന്നു...', { id: progressToast });
      const recoveryResponse = await fetch('/api/registration/recover-captured', {
        method: 'POST', headers: { Authorization: `Bearer ${idToken}` }
      });
      const recovery = await recoveryResponse.json().catch(() => ({}));
      if (!recoveryResponse.ok) throw new Error(recovery.error || 'Captured payment recovery check failed. Do not pay again.');
      if (recovery.recovered && recovery.paymentDetails) {
        toast.success('Existing captured ₹200 payment recovered. No second payment was taken.');
        setPaymentProgress('പേയ്‌മെന്റ് സ്ഥിരീകരിച്ചു. അംഗത്വം സേവ് ചെയ്യുന്നു...');
        toast.loading('പേയ്‌മെന്റ് സ്ഥിരീകരിച്ചു. അംഗത്വം സേവ് ചെയ്യുന്നു...', { id: progressToast });
        submittedToApp = true;
        await onSubmit({
          ...formVals, cleanMobile,
          transactionId: recovery.paymentDetails.paymentId, paymentId: recovery.paymentDetails.paymentId,
          orderId: recovery.paymentDetails.orderId, paymentAmount: regFee, paymentMethod: 'Razorpay',
          paymentStatus: 'PAYMENT_VERIFIED', receiptNumber: recovery.paymentDetails.receiptNumber,
          paymentDate: recovery.paymentDetails.paymentTime.split('T')[0],
          paymentTimeISO: recovery.paymentDetails.paymentTime
        });
        return;
      }

      setPaymentProgress('Razorpay പേയ്‌മെന്റ് തുറക്കുന്നു...');
      toast.loading('Razorpay പേയ്‌മെന്റ് തുറക്കുന്നു...', { id: progressToast });
      const paymentDetails = await processRazorpayPayment({
        paymentType: 'registration',
        memberId: registrationUser.uid,
        name: formVals.name,
        mobile: formVals.mobile,
        email: formVals.email || `${formVals.mobile}@hcrs.society`,
        amount: regFee,
        registrationData: { uid: registrationUser.uid }
      });

      const now = new Date();
      const todayStr = now.toISOString().split('T')[0];
      const timeStr = now.toTimeString().split(' ')[0].substring(0, 5);

      const fullValues = {
        ...formVals,
        cleanMobile,
        transactionId: paymentDetails.paymentId,
        paymentId: paymentDetails.paymentId,
        orderId: paymentDetails.orderId,
        paymentAmount: regFee,
        paymentMethod: 'Razorpay',
        paymentStatus: 'PAYMENT_VERIFIED',
        receiptNumber: paymentDetails.receiptNumber,
        paymentDate: todayStr,
        paymentTime: timeStr,
        paymentTimeISO: paymentDetails.paymentTime,
      };

      setPaymentProgress('പേയ്‌മെന്റ് സ്ഥിരീകരിച്ചു. അംഗത്വം സേവ് ചെയ്യുന്നു...');
      toast.loading('പേയ്‌മെന്റ് സ്ഥിരീകരിച്ചു. അംഗത്വം സേവ് ചെയ്യുന്നു...', { id: progressToast });
      submittedToApp = true;
      await onSubmit(fullValues);
    } catch (err: any) {
      paymentFailed = true;
      if (!submittedToApp) sessionStorage.removeItem('hcrs_registration_in_progress');
      console.error('Razorpay Registration Error:', err);
      toast.error(isNetworkAuthError(err) ? NETWORK_ERROR_MESSAGE_ML : (err.message || 'Payment failed or cancelled.'), { id: progressToast, duration: 8000 });
    } finally {
      if (!paymentFailed) toast.dismiss(progressToast);
      setIsProcessingRazorpay(false);
      setPaymentProgress('');
    }
  };

  const handleQrCodeRegistration = (e: React.FormEvent) => {
    e.preventDefault();
    if (!qrCodePaymentEnabled) {
      toast.error('QR കോഡിലെ സാങ്കേതിക തകരാർ പരിഹരിക്കുന്നതുവരെ ദയവായി പണമടയ്ക്കരുത്.');
      return;
    }
    const cleanTxId = qrTransactionId.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!cleanTxId || cleanTxId.length < 6) {
      toast.error('Please enter a valid 12-digit UPI UTR / Transaction ID (സാധുവായ ട്രാൻസാക്ഷൻ ഐഡി നൽകുക)');
      return;
    }

    setIsSubmittingQr(true);
    const formVals = form.getValues();
    const now = new Date();
    const todayStr = now.toISOString().split('T')[0];
    const timeStr = now.toTimeString().split(' ')[0].substring(0, 5);

    const fullValues = {
      ...formVals,
      cleanMobile: formVals.mobile.replace(/\D/g, '').slice(-10),
      transactionId: cleanTxId,
      paymentId: cleanTxId,
      orderId: '',
      paymentAmount: regFee,
      paymentMethod: 'QR Code',
      paymentStatus: 'Pending Verification',
      receiptNumber: `RCP-REG-${Date.now().toString().slice(-6)}`,
      paymentDate: qrPaymentDate || todayStr,
      paymentTime: qrPaymentTime || timeStr,
      paymentTimeISO: new Date().toISOString(),
    };

    toast.success('Registration Submitted! Verification in Progress / അപേക്ഷ വിജയകരമായി സമർപ്പിച്ചു');
    onSubmit(fullValues);
    setIsSubmittingQr(false);
  };

  const handleNextStep = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!agreeAdhoc) {
      toast.error('Please accept the HCRS Membership declaration / രജിസ്റ്റർ ചെയ്യുന്നതിനായി അഡ്ഹോക്ക് മെമ്പർഷിപ്പ് നിബന്ധനകൾ അംഗീകരിക്കുക');
      return;
    }
    const isValid = await form.trigger();
    if (isValid) {
      const loadingToast = toast.loading('Auditing registration status...');
      try {
        const cleanMobile = form.getValues('mobile').replace(/\D/g, '').slice(-10);
        const usersRef = collection(db, 'users');
        // Older/imported records may store the mobile as +91…, 91…, 0… or "+91 …".
        const q = query(
          usersRef, 
          where('mobile', 'in', [cleanMobile, `+91${cleanMobile}`, `91${cleanMobile}`, `0${cleanMobile}`, `+91 ${cleanMobile}`]), 
          limit(10)
        );
        const resAll = await getDocs(q);
        const res = { empty: !resAll.docs.some(d => ['pending', 'active', 'offline', 'disabled'].includes(String((d.data() as any).status || ''))) };
        if (!res.empty) {
          toast.error("This mobile number is already registered. Please go back and log in. (ഈ മൊബൈൽ നമ്പർ ഉപയോഗിച്ച് നേരത്തെ രജിസ്റ്റർ ചെയ്തതാണ്. ദയവായി ലോഗിൻ ചെയ്യുക.)");
          toast.dismiss(loadingToast);
          return;
        }
        toast.dismiss(loadingToast);
        setStep("payment");
      } catch (err) {
        toast.dismiss(loadingToast);
        toast.error("Failed to verify mobile number. Please try again.");
      }
    } else {
      toast.error("Please fill in all required fields / ദയവായി എല്ലാ ആവശ്യമായ വിവരങ്ങളും പൂരിപ്പിക്കുക");
    }
  };

  const currentValues = form.watch();

  return (
    <div className="min-h-screen pt-2 pb-12 sm:py-12 md:py-20 px-3 sm:px-6 font-sans relative overflow-x-hidden flex flex-col items-center justify-start sm:justify-center">
      {isProcessingRazorpay && (
        <div className="fixed inset-x-0 top-0 z-[9998] bg-amber-500 text-slate-950 px-4 py-3 shadow-lg" role="alert" aria-live="assertive">
          <div className="max-w-xl mx-auto flex items-start gap-3">
            <Loader2 className="w-5 h-5 animate-spin shrink-0 mt-0.5" />
            <div className="text-xs sm:text-sm font-black leading-snug">
              <p>പേയ്‌മെന്റ് / രജിസ്ട്രേഷൻ പ്രോസസ്സ് ചെയ്യുകയാണ്. ദയവായി കാത്തിരിക്കുക — ബാക്ക് അമർത്തുകയോ പേജ് അടയ്ക്കുകയോ ചെയ്യരുത്.</p>
              <p className="font-semibold mt-0.5">Processing – please wait. Do not press Back or close this page until you see the confirmation.</p>
              {paymentProgress && <p className="mt-1 font-bold">{paymentProgress}</p>}
            </div>
          </div>
        </div>
      )}
      {/* Dynamic graphic backdrops */}
      <div className="absolute top-[-20%] left-[-10%] w-[600px] h-[600px] rounded-full bg-brand-magenta/8 blur-3xl pointer-events-none max-md:hidden" />
      <div className="absolute bottom-[-20%] right-[-10%] w-[600px] h-[600px] rounded-full bg-brand-blue/8 blur-3xl pointer-events-none max-md:hidden" />

      <div className="max-w-2xl w-full z-10 mx-auto px-0.5 sm:px-2">
        {/* On phones the actionable form must be the first visible content.
            The full brand header remains unchanged on tablet/desktop. */}
        <div className="hidden sm:block text-center mb-3 sm:mb-8">
          <div className="inline-block p-3 sm:p-5 bg-white shadow-premium rounded-[26px] sm:rounded-[36px] mb-2 sm:mb-4 border border-slate-100 transition-all hover:scale-105">
            <Logo className="w-28 h-28 xs:w-32 xs:h-32 sm:w-44 sm:h-44 md:w-48 md:h-48 mx-auto" size="lg" />
          </div>
          <h2 className="text-xl xs:text-2xl sm:text-4xl font-black text-slate-900 tracking-tight uppercase leading-tight px-1 sm:px-0">
            {t('reg_title', 'Membership Registration')}
          </h2>
          <p className="text-[#c9a227] text-[10.5px] xs:text-xs sm:text-base font-black tracking-widest mt-1 sm:mt-2 uppercase px-1">
            HIGHRICH COMMUNITY REVIVAL SOCIETY
          </p>
        </div>

        {/* Sleek Form Container */}
        <div ref={registrationStartRef} id="membership-registration-start" className="scroll-mt-3 sm:scroll-mt-6">
        <Card className="border-2 border-slate-200 bg-white shadow-2xl overflow-hidden rounded-[26px] sm:rounded-[36px] w-full">
          <CardHeader className="bg-slate-100/90 border-b-2 border-slate-200 p-4 sm:p-7 md:p-8">
            <CardTitle className="text-lg sm:text-2xl font-black text-slate-950 flex items-center gap-2.5 uppercase tracking-tight">
              {step === 'details' ? (
                <>
                  <div className="w-9 h-9 sm:w-11 sm:h-11 rounded-xl sm:rounded-2xl bg-brand-blue/15 flex items-center justify-center text-brand-blue shadow-xs shrink-0">
                    <User className="w-5 h-5 sm:w-6 sm:h-6" />
                  </div>
                  <span>{t('reg_full_title', 'Full Membership Registration')}</span>
                </>
              ) : (
                <>
                  <div className="w-9 h-9 sm:w-11 sm:h-11 rounded-xl sm:rounded-2xl bg-brand-blue/15 flex items-center justify-center text-brand-blue shadow-xs shrink-0">
                    <CreditCard className="w-5 h-5 sm:w-6 sm:h-6" />
                  </div>
                  <span>{t('reg_payment_title', 'Membership Payment')}</span>
                </>
              )}
            </CardTitle>
            <CardDescription className="text-slate-700 font-extrabold uppercase tracking-wider text-xs sm:text-sm mt-1 sm:mt-2">
              {step === 'details' ? 'District Ad Hoc Membership Application • Step 1' : 'Secure Treasury Portal • Step 2'}
            </CardDescription>
          </CardHeader>

          <CardContent className="p-4 sm:p-7 md:p-9">
                    <div className="mb-4 rounded-2xl border-2 border-amber-300 bg-amber-50 px-4 py-3 text-left">
                      <p className="text-xs sm:text-sm font-black text-amber-950 leading-relaxed">ഇത് ഭരണസമിതി തീരുമാനപ്രകാരമുള്ള ജില്ലാ അഡ്ഹോക്ക് അംഗത്വമാണ്. സൊസൈറ്റിയുടെ പൊതുയോഗത്തിലും ഭരണസമിതി തിരഞ്ഞെടുപ്പിലും വോട്ടവകാശം നൽകുന്നതല്ല.</p>
                      <p className="text-[11px] font-bold text-amber-900 mt-1">(This is a District Ad Hoc Membership as decided by the Governing Body. It does not carry voting rights in the General Body or in Governing Body elections.)</p>
                    </div>
            {step === 'details' ? (
              <Form {...form}>
                <form onSubmit={handleNextStep} className="space-y-6 sm:space-y-7">
                  
                  {/* SECTION 1: PERSONAL INFORMATION */}
                  <div className="space-y-4">
                    <div className="flex items-center gap-2 pb-2 border-b border-slate-200 text-slate-900">
                      <User className="w-4 h-4 text-brand-blue" />
                      <h3 className="text-xs sm:text-sm font-black uppercase tracking-wider text-slate-900">
                        1. Personal Details (വ്യക്തിഗത വിവരങ്ങൾ)
                      </h3>
                    </div>

                    {/* Name Input */}
                    <FormField control={form.control} name="name" render={({ field, fieldState }) => (
                      <FormItem className="space-y-1.5">
                        <FormLabel className="text-slate-900 font-black uppercase text-xs sm:text-sm tracking-wide block">
                          {t('reg_fullname_label', "Full Name (പൂർണ്ണമായ പേര്)")} *
                        </FormLabel>
                        <FormControl>
                          <div className="relative">
                            <User className={`absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 transition-colors ${field.value ? "text-brand-blue" : "text-slate-500"}`} />
                            <Input 
                              {...field} 
                              placeholder={t('reg_fullname_placeholder', "Enter your full legal name")} 
                              className={`pl-12 h-[48px] sm:h-12 bg-white border-2 border-slate-300 focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20 focus:bg-white transition-all rounded-xl font-bold text-sm sm:text-base text-slate-950 placeholder:text-slate-400 shadow-xs ${fieldState.error ? 'border-red-500' : ''}`} 
                            />
                          </div>
                        </FormControl>
                        <FormMessage className="text-xs font-bold text-red-600" />
                      </FormItem>
                    )} />

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {/* Phone Input */}
                      <FormField control={form.control} name="mobile" render={({ field, fieldState }) => (
                        <FormItem className="space-y-1.5">
                          <FormLabel className="text-slate-900 font-black uppercase text-xs sm:text-sm tracking-wide block">
                            {t('reg_mobile_label', "Mobile Number (ഫോൺ നമ്പർ)")} *
                          </FormLabel>
                          <FormControl>
                            <div className="relative">
                              <Phone className={`absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 transition-colors ${field.value ? "text-brand-blue" : "text-slate-500"}`} />
                              <Input 
                                {...field} 
                                maxLength={10}
                                onChange={(e) => {
                                  const cleaned = e.target.value.replace(/\D/g, '');
                                  field.onChange(cleaned);
                                }}
                                placeholder="10-digit mobile" 
                                className={`pl-12 h-[48px] sm:h-12 bg-white border-2 border-slate-300 focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20 focus:bg-white transition-all rounded-xl font-bold text-sm sm:text-base text-slate-950 placeholder:text-slate-400 shadow-xs ${fieldState.error ? 'border-red-500' : ''}`} 
                              />
                            </div>
                          </FormControl>
                          <p className="text-[11px] font-semibold text-slate-500">
                            പുതിയ മെമ്പറുടെ സ്വന്തം 10 അക്ക മൊബൈൽ നമ്പർ (ഈ നമ്പറിലാണ് അക്കൗണ്ട് രജിസ്റ്റർ ചെയ്യുന്നത്).
                          </p>
                          <FormMessage className="text-xs font-bold text-red-600" />
                        </FormItem>
                      )} />

                      {/* Email Input */}
                      <FormField control={form.control} name="email" render={({ field, fieldState }) => (
                        <FormItem className="space-y-1.5">
                          <FormLabel className="text-slate-900 font-black uppercase text-xs sm:text-sm tracking-wide block">
                            Email Address (ഇമെയിൽ വിലാസം)
                          </FormLabel>
                          <FormControl>
                            <div className="relative">
                              <Mail className={`absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 transition-colors ${field.value ? "text-brand-blue" : "text-slate-500"}`} />
                              <Input 
                                {...field} 
                                type="email"
                                placeholder="example@mail.com" 
                                className={`pl-12 h-[48px] sm:h-12 bg-white border-2 border-slate-300 focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20 focus:bg-white transition-all rounded-xl font-bold text-sm sm:text-base text-slate-950 placeholder:text-slate-400 shadow-xs ${fieldState.error ? 'border-red-500' : ''}`} 
                              />
                            </div>
                          </FormControl>
                          <FormMessage className="text-xs font-bold text-red-600" />
                        </FormItem>
                      )} />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      {/* Date of Birth */}
                      <FormField control={form.control} name="dob" render={({ field, fieldState }) => (
                        <FormItem className="space-y-1.5">
                          <FormLabel className="text-slate-900 font-black uppercase text-xs tracking-wide block">
                            DOB (ജനന തീയതി) <span className="text-[9px] text-slate-400 normal-case">(Optional / നിർബന്ധമില്ല)</span>
                          </FormLabel>
                          <FormControl>
                            <div className="relative">
                              <Calendar className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500 pointer-events-none" />
                              <Input 
                                {...field} 
                                type="date"
                                className={`pl-10 h-[48px] sm:h-12 bg-white border-2 border-slate-300 focus:border-brand-blue transition-all rounded-xl font-bold text-xs sm:text-sm text-slate-950 shadow-xs ${fieldState.error ? 'border-red-500' : ''}`} 
                              />
                            </div>
                          </FormControl>
                          <FormMessage className="text-xs font-bold text-red-600" />
                        </FormItem>
                      )} />

                      {/* Gender */}
                      <FormField control={form.control} name="gender" render={({ field, fieldState }) => (
                        <FormItem className="space-y-1.5">
                          <FormLabel className="text-slate-900 font-black uppercase text-xs tracking-wide block">
                            Gender (ലിംഗം) *
                          </FormLabel>
                          <Select onValueChange={(value) => {
                            field.onChange(value);
                            form.setValue('district', '');
                            form.setValue('assemblyConstituency', '');
                          }} value={field.value || ""}>
                            <FormControl>
                              <SelectTrigger className={`h-[48px] sm:h-12 bg-white border-2 border-slate-300 focus:border-brand-blue rounded-xl font-bold text-xs sm:text-sm text-slate-950 shadow-xs ${fieldState.error ? 'border-red-500' : ''}`}>
                                <SelectValue placeholder="Select Gender" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              <SelectItem value="Male">Male (പുരുഷൻ)</SelectItem>
                              <SelectItem value="Female">Female (സ്ത്രീ)</SelectItem>
                              <SelectItem value="Other">Other (മറ്റുള്ളവ)</SelectItem>
                            </SelectContent>
                          </Select>
                          <FormMessage className="text-xs font-bold text-red-600" />
                        </FormItem>
                      )} />

                      {/* Blood Group */}
                      <FormField control={form.control} name="bloodGroup" render={({ field, fieldState }) => (
                        <FormItem className="space-y-1.5">
                          <FormLabel className="text-slate-900 font-black uppercase text-xs tracking-wide block">
                            Blood (രക്തഗ്രൂപ്പ്) *
                          </FormLabel>
                          <Select onValueChange={field.onChange} value={field.value || ""}>
                            <FormControl>
                              <SelectTrigger className={`h-[48px] sm:h-12 bg-white border-2 border-slate-300 focus:border-brand-blue rounded-xl font-bold text-xs sm:text-sm text-slate-950 shadow-xs ${fieldState.error ? 'border-red-500' : ''}`}>
                                <div className="flex items-center gap-1.5">
                                  <Heart className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                                  <SelectValue placeholder="Select Blood" />
                                </div>
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {BLOOD_GROUPS.map(bg => (
                                <SelectItem key={bg} value={bg}>{bg}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FormMessage className="text-xs font-bold text-red-600" />
                        </FormItem>
                      )} />
                    </div>
                  </div>

                  {/* SECTION 2: ADDRESS & LOCATION */}
                  <div className="space-y-4 pt-2">
                    <div className="flex items-center gap-2 pb-2 border-b border-slate-200 text-slate-900">
                      <MapPin className="w-4 h-4 text-brand-blue" />
                      <h3 className="text-xs sm:text-sm font-black uppercase tracking-wider text-slate-900">
                        2. Residential Address & Constituency (മേൽവിലാസവും മണ്ഡലവും)
                      </h3>
                    </div>

                    {/* Address Textarea */}
                    <FormField control={form.control} name="address" render={({ field, fieldState }) => (
                      <FormItem className="space-y-1.5">
                        <FormLabel className="text-slate-900 font-black uppercase text-xs sm:text-sm tracking-wide block">
                          House Name / Residential Address (മേൽവിലാസം) *
                        </FormLabel>
                        <FormControl>
                          <Textarea 
                            {...field} 
                            rows={2}
                            placeholder="Enter house name, street, locality" 
                            className={`bg-white border-2 border-slate-300 focus:border-brand-blue focus:ring-2 focus:ring-brand-blue/20 focus:bg-white transition-all rounded-xl font-bold text-sm text-slate-950 placeholder:text-slate-400 shadow-xs ${fieldState.error ? 'border-red-500' : ''}`} 
                          />
                        </FormControl>
                        <FormMessage className="text-xs font-bold text-red-600" />
                      </FormItem>
                    )} />

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {/* Post Office */}
                      <FormField control={form.control} name="postOffice" render={({ field, fieldState }) => (
                        <FormItem className="space-y-1.5">
                          <FormLabel className="text-slate-900 font-black uppercase text-xs sm:text-sm tracking-wide block">
                            Post Office (പോസ്റ്റ് ഓഫീസ്) *
                          </FormLabel>
                          <FormControl>
                            <div className="relative">
                              <Building className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
                              <Input 
                                {...field} 
                                placeholder="Post Office Name" 
                                className={`pl-11 h-[48px] sm:h-12 bg-white border-2 border-slate-300 focus:border-brand-blue rounded-xl font-bold text-sm text-slate-950 placeholder:text-slate-400 shadow-xs ${fieldState.error ? 'border-red-500' : ''}`} 
                              />
                            </div>
                          </FormControl>
                          <FormMessage className="text-xs font-bold text-red-600" />
                        </FormItem>
                      )} />

                      {/* PIN Code */}
                      <FormField control={form.control} name="pincode" render={({ field, fieldState }) => (
                        <FormItem className="space-y-1.5">
                          <FormLabel className="text-slate-900 font-black uppercase text-xs sm:text-sm tracking-wide block">
                            PIN Code (പിൻകോഡ് - 6 Digits) *
                          </FormLabel>
                          <FormControl>
                            <Input 
                              {...field} 
                              maxLength={6}
                              onChange={(e) => {
                                const cleaned = e.target.value.replace(/\D/g, '');
                                field.onChange(cleaned);
                              }}
                              placeholder="6-digit PIN" 
                              className={`h-[48px] sm:h-12 bg-white border-2 border-slate-300 focus:border-brand-blue rounded-xl font-bold text-sm text-slate-950 placeholder:text-slate-400 shadow-xs ${fieldState.error ? 'border-red-500' : ''}`} 
                            />
                          </FormControl>
                          <FormMessage className="text-xs font-bold text-red-600" />
                        </FormItem>
                      )} />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      {/* State */}
                      <FormField control={form.control} name="state" render={({ field, fieldState }) => (
                        <FormItem className="space-y-1.5">
                          <FormLabel className="text-slate-900 font-black uppercase text-xs tracking-wide block">
                            State (സംസ്ഥാനം) *
                          </FormLabel>
                          <Select onValueChange={field.onChange} value={field.value || ""}>
                            <FormControl>
                              <SelectTrigger className={`h-[48px] sm:h-12 bg-white border-2 border-slate-300 focus:border-brand-blue rounded-xl font-bold text-xs sm:text-sm text-slate-950 shadow-xs ${fieldState.error ? 'border-red-500' : ''}`}>
                                <div className="flex items-center gap-1.5">
                                  <Landmark className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                                  <SelectValue placeholder="State" />
                                </div>
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {INDIA_STATES.map(s => <SelectItem key={s.code} value={s.name}>{s.name}</SelectItem>)}
                            </SelectContent>
                          </Select>
                          <FormMessage className="text-xs font-bold text-red-600" />
                        </FormItem>
                      )} />

                      {/* District */}
                      <FormField control={form.control} name="district" render={({ field, fieldState }) => (
                        <FormItem className="space-y-1.5">
                          <FormLabel className="text-slate-900 font-black uppercase text-xs tracking-wide block">
                            District (ജില്ല) *
                          </FormLabel>
                          <Select 
                            onValueChange={(val) => {
                              field.onChange(val);
                              const districtName = selectedState === 'Kerala'
                                ? (DISTRICTS.find(item => item.code === val)?.name || val)
                                : val;
                              const nextConstituencies = selectedState === 'Kerala'
                                ? (CONSTITUENCIES[val] || [])
                                : getIndiaAssemblies(selectedState, districtName);
                              form.setValue('assemblyConstituency', nextConstituencies[0] || '');
                            }} 
                            value={field.value || ""}
                          >
                            <FormControl>
                              <SelectTrigger className={`h-[48px] sm:h-12 bg-white border-2 border-slate-300 focus:border-brand-blue rounded-xl font-bold text-xs sm:text-sm text-slate-950 shadow-xs ${fieldState.error ? 'border-red-500' : ''}`}>
                                <SelectValue placeholder="District" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent className="max-h-60">
                              {availableDistricts.map(d => <SelectItem key={d.value} value={d.value}>{d.label}</SelectItem>)}
                            </SelectContent>
                          </Select>
                          <FormMessage className="text-xs font-bold text-red-600" />
                        </FormItem>
                      )} />

                      {/* Assembly Constituency */}
                      <FormField control={form.control} name="assemblyConstituency" render={({ field, fieldState }) => (
                        <FormItem className="space-y-1.5">
                          <FormLabel className="text-slate-900 font-black uppercase text-xs tracking-wide block">
                            Constituency (മണ്ഡലം) *
                          </FormLabel>
                          <Select 
                            onValueChange={field.onChange} 
                            value={field.value || ""}
                            disabled={!district}
                          >
                            <FormControl>
                              <SelectTrigger className={`h-[48px] sm:h-12 bg-white border-2 border-slate-300 focus:border-brand-blue rounded-xl font-bold text-xs sm:text-sm text-slate-950 shadow-xs ${fieldState.error ? 'border-red-500' : ''}`}>
                                <SelectValue placeholder={district ? "Constituency" : "Select District"} />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent className="max-h-60">
                              {availableConstituencies.map(ac => <SelectItem key={ac} value={ac}>{ac}</SelectItem>)}
                            </SelectContent>
                          </Select>
                          <FormMessage className="text-xs font-bold text-red-600" />
                        </FormItem>
                      )} />
                    </div>
                  </div>

                  {/* SECTION 3: LEADER / SPONSOR DETAILS */}
                  <div className="space-y-4 pt-2">
                    <div className="flex flex-col gap-1 pb-2 border-b border-slate-200 text-slate-900">
                      <div className="flex items-center gap-2">
                        <User className="w-4 h-4 text-brand-blue" />
                        <h3 className="text-xs sm:text-sm font-black uppercase tracking-wider text-slate-900">
                          3. Leader / Sponsor Details <span className="text-[11px] font-bold text-slate-500 normal-case">(Optional)</span>
                        </h3>
                      </div>
                      <p className="text-[11px] font-bold text-slate-600">
                        * Leader / Sponsor name and mobile number can be provided for records (Optional).
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {/* Leader / Sponsor Name */}
                      <FormField control={form.control} name="sponsorName" render={({ field, fieldState }) => (
                        <FormItem className="space-y-1.5">
                          <FormLabel className="text-slate-900 font-black uppercase text-xs sm:text-sm tracking-wide block">
                            Leader / Sponsor Name <span className="text-[11px] font-bold text-slate-500 normal-case">(Optional)</span>
                          </FormLabel>
                          <FormControl>
                            <div className="relative">
                              <User className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
                              <Input 
                                {...field} 
                                placeholder="Enter Leader / Sponsor Name (Optional)" 
                                className={`pl-12 h-[48px] sm:h-12 bg-white border-2 border-slate-300 focus:border-brand-blue rounded-xl font-bold text-sm text-slate-950 placeholder:text-slate-400 shadow-xs ${fieldState.error ? 'border-red-500 ring-2 ring-red-200' : ''}`} 
                              />
                            </div>
                          </FormControl>
                          <FormMessage className="text-xs font-bold text-red-600" />
                        </FormItem>
                      )} />

                      {/* Leader / Sponsor Mobile */}
                      <FormField control={form.control} name="sponsorMobile" render={({ field, fieldState }) => (
                        <FormItem className="space-y-1.5">
                          <FormLabel className="text-slate-900 font-black uppercase text-xs sm:text-sm tracking-wide block">
                            Leader / Sponsor Mobile <span className="text-[11px] font-bold text-slate-500 normal-case">(Optional)</span>
                          </FormLabel>
                          <FormControl>
                            <div className="relative">
                              <Phone className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
                              <Input 
                                {...field} 
                                type="tel"
                                maxLength={10}
                                placeholder="10-digit mobile number (Optional)" 
                                onChange={e => field.onChange(e.target.value.replace(/\D/g, ''))}
                                className={`pl-12 h-[48px] sm:h-12 bg-white border-2 border-slate-300 focus:border-brand-blue rounded-xl font-bold text-sm text-slate-950 placeholder:text-slate-400 shadow-xs ${fieldState.error ? 'border-red-500' : ''}`} 
                              />
                              {sponsorLookupStatus?.loading && (
                                <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 animate-spin text-brand-blue" />
                              )}
                            </div>
                          </FormControl>
                          <FormMessage className="text-xs font-bold text-red-600" />
                        </FormItem>
                      )} />
                    </div>

                    {/* Sponsor Verification Feedback Banner */}
                    {sponsorLookupStatus?.verified && (
                      <div className="p-3 bg-emerald-50 border border-emerald-300 rounded-xl flex items-start gap-2.5 animate-in fade-in">
                        <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                        <div className="text-xs">
                          <p className="font-bold text-emerald-950">
                            അംഗീകൃത HCRS മെമ്പർ / ലീഡർ: <span className="font-black text-emerald-800 underline">{sponsorLookupStatus.name}</span> {sponsorLookupStatus.membershipId ? `(ID: ${sponsorLookupStatus.membershipId})` : ''}
                          </p>
                          <p className="text-emerald-700 text-[11px] mt-0.5">
                            ✓ നിലവിലുള്ള മെമ്പറുടെ നമ്പർ സ്പോൺസറായി വിജയകരമായി സ്വീകരിച്ചു. പുതിയ മെമ്പർഷിപ്പ് നിങ്ങളുടെ സ്വന്തം നമ്പറിലായിരിക്കും രജിസ്റ്റർ ചെയ്യുക.
                          </p>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* SECTION 4: ACCOUNT SECURITY & PIN */}
                  <div className="space-y-4 pt-2">
                    <div className="flex items-center gap-2 pb-2 border-b border-slate-200 text-slate-900">
                      <Lock className="w-4 h-4 text-brand-blue" />
                      <h3 className="text-xs sm:text-sm font-black uppercase tracking-wider text-slate-900">
                        4. Portal Login Password (ലോഗിൻ പാസ്‌വേഡ്)
                      </h3>
                    </div>

                    <FormField control={form.control} name="pin" render={({ field, fieldState }) => (
                      <FormItem className="space-y-1.5">
                        <FormLabel className="text-slate-900 font-black uppercase text-xs sm:text-sm tracking-wide block">
                          Create Account Password / PIN (കുറഞ്ഞത് 6 അക്ഷരങ്ങൾ/അക്കങ്ങൾ) *
                        </FormLabel>
                        <FormControl>
                          <div className="relative">
                            <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-500" />
                            <Input 
                              {...field} 
                              type="password"
                              placeholder="Enter login password" 
                              className={`pl-12 h-[48px] sm:h-12 bg-white border-2 border-slate-300 focus:border-brand-blue rounded-xl font-bold text-sm text-slate-950 placeholder:text-slate-400 shadow-xs ${fieldState.error ? 'border-red-500' : ''}`} 
                            />
                          </div>
                        </FormControl>
                        <p className="text-[11px] text-slate-600 font-semibold mt-1">
                          ഈ പാസ്‌വേഡും നിങ്ങളുടെ മൊബൈൽ നമ്പറും ഉപയോഗിച്ച് ഭാവിയിൽ വെബ്സൈറ്റിൽ നേരിട്ട് ലോഗിൻ ചെയ്യാൻ സാധിക്കും.
                        </p>
                        <FormMessage className="text-xs font-bold text-red-600" />
                      </FormItem>
                    )} />
                  </div>

                  {/* HCRS DECLARATION / CONSENT CHECKBOX */}
                  <div 
                    onClick={() => setAgreeAdhoc(!agreeAdhoc)}
                    className={`p-4.5 sm:p-5 rounded-2xl border-2 transition-all cursor-pointer flex items-start gap-3.5 ${
                        agreeAdhoc 
                          ? 'border-brand-magenta bg-brand-magenta/5 shadow-sm' 
                          : 'border-slate-300 hover:border-slate-400 bg-slate-50 shadow-xs'
                    }`}
                  >
                    <Checkbox 
                      checked={agreeAdhoc} 
                      onCheckedChange={(val) => setAgreeAdhoc(!!val)} 
                      className={`w-5.5 h-5.5 mt-0.5 pointer-events-none shrink-0 ${
                        agreeAdhoc 
                          ? 'border-brand-magenta bg-brand-magenta text-white' 
                          : 'border-slate-400 bg-white'
                      }`} 
                    />
                    <div className="flex-1 min-w-0 space-y-1">
                      <p className={`text-xs sm:text-sm font-black leading-relaxed ${agreeAdhoc ? 'text-slate-950' : 'text-slate-900'}`}>
                        ഞാൻ HCRS (ഹൈറിച്ച് കമ്മ്യൂണിറ്റി റിവൈവൽ സൊസൈറ്റി) ഭരണഘടനാ തത്വങ്ങളും അഡ്ഹോക്ക് മെമ്പർഷിപ്പ് നിബന്ധനകളും വായിച്ചു മനസ്സിലാക്കി പൂർണ്ണമായും അംഗീകരിക്കുന്നു. *
                      </p>
                      <p className="text-[11px] text-slate-600 font-bold">
                        (I agree to abide by the Society Rules, Regulations and Terms & Conditions of HCRS Adhoc Membership)
                      </p>
                    </div>
                  </div>

                  {/* Move to Step 2 Button */}
                  <Button 
                    type="submit" 
                    disabled={!agreeAdhoc || (district && districtQuotas[district] !== undefined && districtQuotas[district] > 0 && (districtQuotasUsed[district] || 0) >= districtQuotas[district])}
                    className="w-full h-[52px] sm:h-14 rounded-2xl text-xs sm:text-sm font-black transition-all shadow-lg shadow-brand-blue/25 hover:shadow-brand-blue/35 uppercase tracking-widest bg-brand-blue hover:bg-[#083D91] text-white disabled:opacity-50 flex items-center justify-center gap-2 hover:translate-y-[-1px] active:translate-y-0 px-4 cursor-pointer"
                  >
                    {(district && districtQuotas[district] !== undefined && districtQuotas[district] > 0 && (districtQuotasUsed[district] || 0) >= districtQuotas[district])
                      ? t('reg_quota_exhausted', 'Quota Exhausted / ക്വാട്ട കഴിഞ്ഞു') 
                      : t('reg_proceed_to_payment', 'Proceed to Payment / പേയ്മെന്റിലേക്ക് പോവുക (₹200)')}
                    <ArrowRight className="w-5 h-5 text-white shrink-0" />
                  </Button>
                </form>
              </Form>
            ) : (
              <motion.div initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} className="space-y-6">
                {/* Applicant Summary Card */}
                <div className="bg-slate-50 border-2 border-slate-200 rounded-2xl p-4 sm:p-5 space-y-3">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                    <span className="text-xs font-black text-slate-900 uppercase">അപേക്ഷകന്റെ വിവരങ്ങൾ (Applicant Review)</span>
                    <span className="text-xs font-extrabold text-brand-blue bg-blue-100 px-2.5 py-0.5 rounded-md">Step 2 of 2</span>
                  </div>
                  
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="text-slate-500 font-bold block">പേര് (Name):</span>
                      <span className="text-slate-950 font-black text-sm">{currentValues.name}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 font-bold block">മൊബൈൽ (Mobile):</span>
                      <span className="text-slate-950 font-black text-sm">{currentValues.mobile}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 font-bold block">ജില്ല / മണ്ഡലം:</span>
                      <span className="text-slate-900 font-bold">{currentValues.district} / {currentValues.assemblyConstituency}</span>
                    </div>
                    <div>
                      <span className="text-slate-500 font-bold block">രക്തഗ്രൂപ്പ് (Blood Group):</span>
                      <span className="text-rose-700 font-black">{currentValues.bloodGroup}</span>
                    </div>
                  </div>
                </div>

                {/* PAYMENT METHOD SELECTION (When both are enabled) */}
                {razorpayEnabled && qrCodePaymentEnabled && (
                  <div className="grid grid-cols-2 gap-2 bg-slate-100 p-1.5 rounded-2xl border-2 border-slate-200">
                    <button
                      type="button"
                      onClick={() => setActivePaymentMethod('qrcode')}
                      className={`py-3 px-3 rounded-xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 transition-all cursor-pointer ${
                        activePaymentMethod === 'qrcode'
                          ? 'bg-brand-magenta text-white shadow-md'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <QrCode className="w-4 h-4" />
                      QR Code / UPI
                    </button>
                    <button
                      type="button"
                      onClick={() => setActivePaymentMethod('razorpay')}
                      className={`py-3 px-3 rounded-xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 transition-all cursor-pointer ${
                        activePaymentMethod === 'razorpay'
                          ? 'bg-brand-blue text-white shadow-md'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <CreditCard className="w-4 h-4" />
                      Razorpay Online
                    </button>
                  </div>
                )}

                {/* 1. RAZORPAY PAYMENT VIEW */}
                {((razorpayEnabled && !qrCodePaymentEnabled) || (razorpayEnabled && qrCodePaymentEnabled && activePaymentMethod === 'razorpay')) && (
                  <div className="bg-gradient-to-br from-blue-900 via-slate-900 to-indigo-950 text-white rounded-[28px] p-5 sm:p-7 border-2 border-brand-blue shadow-2xl relative overflow-hidden space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="w-11 h-11 rounded-2xl bg-brand-blue/30 flex items-center justify-center text-white border border-brand-blue/50 shrink-0 shadow-inner">
                          <CreditCard className="w-6 h-6 text-brand-magenta" />
                        </div>
                        <div>
                          <h4 className="font-extrabold text-white text-base sm:text-lg uppercase tracking-wide">
                            Razorpay Instant Payment
                          </h4>
                          <p className="text-xs text-blue-200 font-extrabold uppercase tracking-wider">
                            UPI • GPay • PhonePe • Cards • NetBanking
                          </p>
                        </div>
                      </div>
                      <div className="bg-emerald-500/25 text-emerald-300 border border-emerald-400/50 text-xs sm:text-sm font-black px-3.5 py-1.5 rounded-xl uppercase tracking-wider w-fit shrink-0">
                        Amount: ₹{regFee} (Fixed)
                      </div>
                    </div>

                    <p className="text-xs text-slate-100 font-bold leading-relaxed bg-black/40 p-3.5 rounded-2xl border border-white/15">
                      പുതിയ അംഗത്വ രജിസ്ട്രേഷൻ ഫീസ് <span className="text-emerald-400 font-extrabold">₹{regFee}</span> ആയി സിസ്റ്റം നേരിട്ട് ക്രമീകരിച്ചിരിക്കുന്നു. താഴെയുള്ള ബട്ടൺ ക്ലിക്ക് ചെയ്ത് Razorpay വഴി നേരിട്ട് തുക അടയ്ക്കാം.
                    </p>

                    <Button
                      type="button"
                      onClick={handleRazorpayRegistration}
                      disabled={isProcessingRazorpay}
                      className="w-full h-14 rounded-2xl font-black bg-gradient-to-r from-emerald-500 to-teal-600 text-slate-950 hover:from-emerald-400 hover:to-teal-500 shadow-xl shadow-emerald-500/20 text-xs sm:text-sm uppercase tracking-widest flex items-center justify-center gap-2.5 transition-all hover:scale-[1.01] active:scale-95 cursor-pointer"
                    >
                      {isProcessingRazorpay ? <Loader2 className="w-5 h-5 animate-spin" /> : <ShieldCheck className="w-5 h-5" />}
                      <span>{isProcessingRazorpay ? 'Processing... / പ്രോസസ്സ് ചെയ്യുന്നു...' : `Pay ₹${regFee} via Razorpay (₹${regFee} ഓൺലൈൻ അടയ്ക്കുക)`}</span>
                    </Button>
                    {isProcessingRazorpay && paymentProgress && (
                      <>
                        {paymentProgress.startsWith('പേയ്‌മെന്റ് സ്ഥിരീകരിച്ചു') && (
                          <p role="note" className="rounded-xl border border-amber-300/50 bg-amber-500/10 px-3.5 py-3 text-center text-xs sm:text-sm font-bold leading-relaxed text-amber-100">
                            ശ്രദ്ധിക്കുക: പേയ്‌മെന്റ് ലഭിച്ചു. താങ്കളുടെ രജിസ്ട്രേഷൻ പൂർത്തിയായ വിവരം ലഭിക്കുന്നത് വരെ Back ബട്ടൺ അമർത്തുകയോ ഈ പേജ് അടയ്ക്കുകയോ ചെയ്യരുത്. ദയവായി കാത്തിരിക്കുക.
                          </p>
                        )}
                        <p role="status" aria-live="polite" className="flex items-center justify-center gap-2 rounded-xl border border-white/15 bg-black/25 px-3 py-3 text-center text-xs sm:text-sm font-bold text-emerald-100">
                          <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                          <span>{paymentProgress}</span>
                        </p>
                      </>
                    )}
                  </div>
                )}

                {/* 2. QR CODE / UPI PAYMENT VIEW */}
                {((!razorpayEnabled && qrCodePaymentEnabled) || (razorpayEnabled && qrCodePaymentEnabled && activePaymentMethod === 'qrcode')) && (
                  <form onSubmit={handleQrCodeRegistration} className="bg-slate-900 text-white rounded-[28px] p-5 sm:p-7 border-2 border-brand-magenta shadow-2xl space-y-5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="w-11 h-11 rounded-2xl bg-brand-magenta/30 flex items-center justify-center text-white border border-brand-magenta/50 shrink-0 shadow-inner">
                          <QrCode className="w-6 h-6 text-brand-magenta" />
                        </div>
                        <div>
                          <h4 className="font-extrabold text-white text-base sm:text-lg uppercase tracking-wide">
                            Official QR Code / UPI Payment
                          </h4>
                          <p className="text-xs text-pink-200 font-bold uppercase tracking-wider">
                            GPay • PhonePe • Paytm • BHIM • NetBanking
                          </p>
                        </div>
                      </div>
                      <div className="bg-emerald-500/25 text-emerald-300 border border-emerald-400/50 text-xs sm:text-sm font-black px-3.5 py-1.5 rounded-xl uppercase tracking-wider w-fit shrink-0">
                        Fee: ₹{regFee} (Fixed)
                      </div>
                    </div>

                    {/* QR Code and Account Info Card */}
                    <div className="flex flex-col sm:flex-row items-center gap-5 bg-slate-950 p-4 sm:p-5 rounded-2xl border border-slate-800">
                      <div className="bg-white p-3 rounded-2xl shadow-lg shrink-0">
                        <img
                          src={getUpiQrImageUrl(
                            orgSettings.upiId || HCRS_OFFICIAL_UPI_ID,
                            orgSettings.upiAccountName || HCRS_OFFICIAL_UPI_NAME,
                            regFee,
                            250
                          )}
                          alt="HCRS Official UPI QR Code"
                          className="w-56 sm:w-64 h-auto max-h-[34rem] object-contain"
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            e.currentTarget.src = HCRS_OFFICIAL_MERCHANT_QR_IMAGE_URL;
                          }}
                        />
                      </div>
                      <div className="space-y-2 text-center sm:text-left flex-1 min-w-0">
                        <div className="flex items-center justify-center sm:justify-start gap-2">
                          <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">Official Society UPI ID:</span>
                        </div>
                        <div className="flex items-center justify-center sm:justify-start gap-2 bg-slate-900 p-2.5 rounded-xl border border-slate-800">
                          <span className="font-mono font-black text-xs sm:text-sm text-emerald-400 select-all truncate">
                            {orgSettings.upiId || 'gpay-11261967768@okbizaxis'}
                          </span>
                          <button
                            type="button"
                            onClick={() => copyToClipboard(orgSettings.upiId || 'gpay-11261967768@okbizaxis', 'UPI ID')}
                            className="text-[10px] font-black text-brand-blue hover:text-white bg-blue-500/20 px-2 py-1 rounded-lg flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            <Copy className="w-3 h-3" /> Copy
                          </button>
                        </div>
                        <p className="text-xs font-extrabold text-slate-200">
                          {orgSettings.upiAccountName || 'HIGHRICH COMMUNITY REVIVAL SOCIETY'}
                        </p>
                        {orgSettings.bankName && (
                          <div className="text-[10px] text-slate-400 font-medium space-y-0.5 pt-1 border-t border-slate-800/80">
                            <p><span className="text-slate-300 font-bold">Bank:</span> {orgSettings.bankName}</p>
                            {orgSettings.accountNumber && (
                              <p><span className="text-slate-300 font-bold">A/C:</span> {orgSettings.accountNumber} {orgSettings.ifscCode && `(IFSC: ${orgSettings.ifscCode})`}</p>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Step-by-step instruction notice */}
                    <div className="bg-black/40 p-3.5 rounded-2xl border border-white/10 text-xs text-slate-200 space-y-1">
                      <p className="font-black text-brand-magenta text-[11px] uppercase tracking-wider">
                        നിർദ്ദേശങ്ങൾ (Payment Steps):
                      </p>
                      <p className="text-[11px] leading-relaxed text-slate-300">
                        {orgSettings.qrInstructions || 'മുകളിലുള്ള QR Code സ്കാൻ ചെയ്തോ UPI ID വഴിയോ ₹200 അടയ്ക്കുക. പേയ്‌മെന്റ് പൂർത്തിയായ ശേഷം ലഭിക്കുന്ന 12 അക്ക UPI UTR / Transaction ID താഴെ നൽകുക.'}
                      </p>
                    </div>

                    {/* UTR / Transaction ID Input Field */}
                    <div className="space-y-2 text-left bg-slate-950 p-4 rounded-2xl border border-slate-800">
                      <label className="text-xs font-black uppercase tracking-wider text-slate-200 flex items-center justify-between">
                        <span>12-Digit UPI UTR / Transaction ID *</span>
                        <span className="text-[10px] font-bold text-emerald-400">നിർബന്ധം (Mandatory)</span>
                      </label>
                      <Input
                        required
                        value={qrTransactionId}
                        onChange={(e) => setQrTransactionId(e.target.value.toUpperCase())}
                        placeholder="e.g. 412356789012 or UPI Ref No"
                        className="h-12 rounded-xl bg-slate-900 border-2 border-slate-700 focus:border-brand-magenta font-mono text-sm font-black text-white"
                      />
                      <p className="text-[10px] text-slate-400 font-semibold">
                        GPay / PhonePe / Paytm ഹിസ്റ്ററിയിൽ കാണുന്ന 12 അക്ക UPI റഫറൻസ് നമ്പർ (UTR) ഇവിടെ കൃത്യമായി രേഖപ്പെടുത്തുക.
                      </p>
                    </div>

                    {/* Date & Time fields */}
                    <div className="grid grid-cols-2 gap-3 text-left">
                      <div className="space-y-1">
                        <label className="text-[10px] font-black uppercase text-slate-400">Payment Date</label>
                        <Input
                          type="date"
                          value={qrPaymentDate}
                          onChange={(e) => setQrPaymentDate(e.target.value)}
                          className="h-10 text-xs font-bold bg-slate-950 border-slate-800 text-white rounded-xl"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] font-black uppercase text-slate-400">Payment Time</label>
                        <Input
                          type="time"
                          value={qrPaymentTime}
                          onChange={(e) => setQrPaymentTime(e.target.value)}
                          className="h-10 text-xs font-bold bg-slate-950 border-slate-800 text-white rounded-xl"
                        />
                      </div>
                    </div>

                    <Button
                      type="submit"
                      disabled={isSubmittingQr || !qrTransactionId.trim()}
                      className="w-full h-14 rounded-2xl font-black bg-gradient-to-r from-emerald-500 to-teal-600 text-slate-950 hover:from-emerald-400 hover:to-teal-500 shadow-xl shadow-emerald-500/20 text-xs sm:text-sm uppercase tracking-widest flex items-center justify-center gap-2.5 transition-all hover:scale-[1.01] active:scale-95 cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-5 h-5" />
                      <span>{isSubmittingQr ? 'Submitting...' : 'Submit Registration (അപേക്ഷ സമർപ്പിക്കുക)'}</span>
                    </Button>
                  </form>
                )}

                {/* 3. BOTH DISABLED VIEW */}
                {!razorpayEnabled && !qrCodePaymentEnabled && !settingsLoaded && (
                  <div className="bg-slate-50 border-2 border-slate-200 p-6 rounded-3xl text-center space-y-2">
                    <p className="text-sm font-black text-slate-700">പേയ്‌മെന്റ് ഓപ്ഷനുകൾ ലോഡ് ചെയ്യുന്നു... (Loading payment options...)</p>
                    <p className="text-xs text-slate-500">ഇന്റർനെറ്റ് വേഗത കുറവാണെങ്കിൽ കുറച്ച് സെക്കൻഡ് കാത്തിരിക്കുക.</p>
                  </div>
                )}
                {!razorpayEnabled && !qrCodePaymentEnabled && settingsLoaded && (
                  <div className="bg-amber-50 border-2 border-amber-300 p-6 rounded-3xl text-center space-y-3">
                    <AlertTriangle className="w-10 h-10 text-amber-600 mx-auto" />
                    <h4 className="text-base font-black text-amber-900 uppercase">QR Payment Temporarily Unavailable</h4>
                    <p className="text-xs text-amber-800 font-medium leading-relaxed max-w-md mx-auto">
                      QR കോഡിലെ സാങ്കേതിക തകരാർ പരിഹരിക്കുന്നതുവരെ ദയവായി പണമടയ്ക്കരുത്. QR പേയ്‌മെന്റ് സംവിധാനം പൂർണ്ണമായി ശരിയായാൽ ഈ അറിയിപ്പ് ഇവിടെനിന്ന് സ്വയം നീക്കം ചെയ്യുന്നതാണ്.
                    </p>
                  </div>
                )}

                <div className="pt-2">
                  <Button 
                    type="button" 
                    variant="outline" 
                    onClick={() => setStep('details')}
                    disabled={isProcessingRazorpay}
                    className="w-full h-12 rounded-2xl text-slate-800 hover:text-slate-950 font-black uppercase tracking-widest text-xs border-2 border-slate-300 bg-white hover:bg-slate-100 transition-all flex items-center justify-center gap-2 shadow-xs cursor-pointer"
                  >
                    <ArrowLeft className="w-4 h-4 text-slate-800" /> {t('reg_go_back_btn', 'Go Back / വിവരങ്ങൾ തിരുത്തുക')}
                  </Button>
                </div>
              </motion.div>
            )}
          </CardContent>
        </Card>
        </div>
      </div>
    </div>
  );
}
