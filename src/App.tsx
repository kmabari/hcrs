import { isMainAdminAccount, getDistrictAdminDistrict } from './lib/adminAccess';
import { MAX_FORMS, isChildRelation, relationLabelOf, familyOrder, childSlotFormNo, childSlotOf , collapseDuplicateClaims } from './lib/familySlots';
import { authenticatedFetch } from './lib/authenticatedFetch';
import { useState, useEffect, useCallback, lazy, Suspense, useRef } from 'react';
import LandingPage from './components/LandingPage';
import RegistrationForm from './components/RegistrationForm';
import RenewalForm from './RenewalForm';
import LoginForm from './components/LoginForm';
import GalleryPage from './components/GalleryPage';
import MembershipCard from './components/MembershipCard';
import ProfileEditForm from './components/ProfileEditForm';
import ChangePasswordForm from './components/ChangePasswordForm';
import PaymentReceipts from './components/PaymentReceipts';
import { SupportClaimForm } from './components/SupportClaimForm';
import OperatorDashboard from './components/OperatorDashboard';
import AdminDashboard from './components/AdminDashboard';
import AiChatSupport from './components/AiChatSupport';
import Logo from './Logo';
import { UserProfile } from './types';
import { subscribeToOrgSettings, OrgSettings, defaultSettings, subscribeToAnnouncements, Announcement } from './lib/cms';
import { Toaster } from '@/components/ui/sonner';
import { toast } from 'sonner';
import { reconcilePendingRenewal } from './lib/razorpay';
import { DISTRICTS, CONSTITUENCIES, LOGO_URL, FALLBACK_LOGO_URL, getDistrictCode, getAssemblyCode, generateNewMembershipId } from './constants';
import { INDIA_STATE_CODES } from './data/indiaLocations';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { auth, db, storage, handleFirestoreError, OperationType, secondaryAuth, secondaryDb } from './lib/firebase';
import { createUserWithEmailAndPassword, signInWithEmailAndPassword, onAuthStateChanged, signOut, signInWithPopup, signInWithRedirect, getRedirectResult, updatePassword } from 'firebase/auth';
import SerialCardModal, { serialCardFromClaim, type SerialCardData } from './components/SerialCardModal';
import { ArrowLeft, Clock, LogOut, Camera, ShieldCheck, RefreshCw, Users, ShieldAlert, ArrowRight, Eye, EyeOff, Pencil, Trash2, MoreVertical, Receipt, Mail, Smartphone, Search, MapPin, Plus, CheckCircle2, AlertTriangle, Info, Printer, Download, Share2, FileText, MessageCircle, LayoutDashboard } from 'lucide-react';
import { Timestamp, setDoc, doc, updateDoc, deleteDoc, collection, onSnapshot, query, getDoc, getDocs, runTransaction, serverTimestamp, where, increment, limit, addDoc, writeBatch, getDocsFromServer, getDocFromServer, getCountFromServer } from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { compressImage } from './lib/imageUtils';
import { googleProvider } from './lib/firebase';
import { printCourtComboReport, printCourtClaimReport, shareCourtComboPdf, downloadCourtComboPdf, downloadCourtClaimPdf, getCourtComboHtml, getSingleCourtClaimHtml } from './lib/claimPrint';
import { sendWAMessage } from './lib/whatsapp';
import OperationJanamail from "./components/OperationJanamail";
import YouTubeVideoCard from './components/YouTubeVideoCard';
import { ELedgerModule } from "./eledger";
import { InfinityBorderCard } from './components/InfinityBorderCard';
import { InfinityBorderButton } from './components/InfinityBorderButton';
import { idbGet, idbSet } from './lib/idbCache';
import { normalizeDistrictCode, isDistrictMatch, resolveDistrictFromSlugOrCode, getDistrictName } from './lib/districtUtils';
const MAIN_ADMINS = [
  'kmabarikiyafoods@gmail.com',
  'hcrsindia@gmail.com',
  'admin@hcrs.society',
  '9645934571@hcrs.society',
  'mabarikiyafoods@gmail.com',
  'hcrskerala@gmail.com'
];

// Public login aliases only. Password verification is still performed by
// Firebase Authentication against the existing admin email account. Never put
// an admin password or password hash in browser code or Git.
const ADMIN_MOBILE_ALIASES: Record<string, string> = {
  '9349711410': 'kmabarikiyafoods@gmail.com'
};

const SECOND_ADMINS = [
  'hcrskasaragod@hcrs.society',
  'hcrsksd@hcrs.society',
  'hcrskannur@hcrs.society',
  'hcrsknr@hcrs.society',
  'hcrswayanad@hcrs.society',
  'hcrswyd@hcrs.society',
  'hcrskozhikode@hcrs.society',
  'hcrskoz@hcrs.society',
  'hcrsmalappuram@hcrs.society',
  'hcrsmlp@hcrs.society',
  'hcrsmpm@hcrs.society',
  'hcrspalakkad@hcrs.society',
  'hcrspkd@hcrs.society',
  'hcrsthrissur@hcrs.society',
  'hcrstcr@hcrs.society',
  'hcrsernakulam@hcrs.society',
  'hcrsekm@hcrs.society',
  'hcrsidukki@hcrs.society',
  'hcrsidk@hcrs.society',
  'hcrskottayam@hcrs.society',
  'hcrsktm@hcrs.society',
  'hcrsalappuzha@hcrs.society',
  'hcrsalp@hcrs.society',
  'hcrspathanamthitta@hcrs.society',
  'hcrspta@hcrs.society',
  'hcrskollam@hcrs.society',
  'hcrsklm@hcrs.society',
  'hcrsthiruvananthapuram@hcrs.society',
  'hcrstvm@hcrs.society'
];

const getStrictDistrictFromEmail = getDistrictAdminDistrict;

// Resilient server-first Firestore fetchers with timeout safeguards to guarantee responsive UI
// while fetching fresh live data from Firestore backend.
export const fetchDocsServerFirst = async (q: any, timeoutMs = 2500) => {
  try {
    const serverPromise = getDocsFromServer(q);
    const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs));
    const serverSnap: any = await Promise.race([serverPromise, timeoutPromise]);
    if (serverSnap && !serverSnap.empty) return serverSnap;
  } catch (err: any) {
    // Network offline, timeout or permission edge-case, fall through to cache/standard getDocs
  }
  return await getDocs(q);
};

export const fetchDocServerFirst = async (docRef: any, timeoutMs = 2500) => {
  try {
    const serverPromise = getDocFromServer(docRef);
    const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs));
    const serverSnap: any = await Promise.race([serverPromise, timeoutPromise]);
    if (serverSnap && serverSnap.exists()) return serverSnap;
  } catch (err: any) {}
  return await getDoc(docRef);
};

export const selectBestUserDocument = (docs: any[], originalInput?: string) => {
  if (!docs || docs.length === 0) return null;
  const inputClean = (originalInput || '').trim().toLowerCase();
  const inputDigits = inputClean.replace(/\D/g, '').slice(-10);

  const sorted = [...docs].sort((a, b) => {
    const dataA = typeof a.data === 'function' ? a.data() : a;
    const dataB = typeof b.data === 'function' ? b.data() : b;
    const idA = a.id || dataA.uid || '';
    const idB = b.id || dataB.uid || '';

    // 0. Super Admin / Admin Input Priority
    const isMainAdminInput = MAIN_ADMINS.some(e => e.toLowerCase() === inputClean) || inputDigits === '9645934571';
    const isAdmA = dataA.role === 'admin' || dataA.isAdmin === true;
    const isAdmB = dataB.role === 'admin' || dataB.isAdmin === true;
    if (isMainAdminInput) {
      if (isAdmA && !isAdmB) return -1;
      if (isAdmB && !isAdmA) return 1;
    }

    // 1. Active & Approved Status (Active accounts always beat deleted/rejected/pending)
    const isActiveA = (dataA.status === 'active' || dataA.isApproved === true) && dataA.status !== 'deleted';
    const isActiveB = (dataB.status === 'active' || dataB.isApproved === true) && dataB.status !== 'deleted';
    if (isActiveA && !isActiveB) return -1;
    if (isActiveB && !isActiveA) return 1;

    // 2. Unexpired Status (expiryDate in future > expired)
    const now = Date.now();
    const getExpiryTime = (data: any) => {
      const exp = data?.expiryDate;
      if (!exp) return 0;
      const t = exp.toDate ? exp.toDate().getTime() : (exp.seconds ? exp.seconds * 1000 : new Date(exp).getTime());
      return isNaN(t) ? 0 : t;
    };
    const expA = getExpiryTime(dataA);
    const expB = getExpiryTime(dataB);
    const isUnexpiredA = expA > now;
    const isUnexpiredB = expB > now;
    if (isUnexpiredA && !isUnexpiredB) return -1;
    if (isUnexpiredB && !isUnexpiredA) return 1;

    // 3. Not stuck in renewal pending
    const isRenPendingA = dataA?.renewalPending === true;
    const isRenPendingB = dataB?.renewalPending === true;
    if (!isRenPendingA && isRenPendingB) return -1;
    if (isRenPendingA && !isRenPendingB) return 1;

    // 4. Complete Member Profile (has real name and official HCRS membershipId)
    const hasNameA = Boolean(dataA?.name && dataA.name !== 'Member' && String(dataA.name).trim().length > 1);
    const hasNameB = Boolean(dataB?.name && dataB.name !== 'Member' && String(dataB.name).trim().length > 1);
    const hasMemIdA = Boolean(dataA?.membershipId && String(dataA.membershipId).toUpperCase().startsWith('HCRS'));
    const hasMemIdB = Boolean(dataB?.membershipId && String(dataB.membershipId).toUpperCase().startsWith('HCRS'));
    const scoreA = (hasNameA ? 2 : 0) + (hasMemIdA ? 2 : 0);
    const scoreB = (hasNameB ? 2 : 0) + (hasMemIdB ? 2 : 0);
    if (scoreA !== scoreB) return scoreB - scoreA;

    // 5. Expiry timestamp (latest expiry wins)
    if (expA !== expB) return expB - expA;

    // 6. Recent activity timestamp
    const getActivityTime = (data: any) => {
      const t = data?.renewalApprovedAt || data?.renewalDate || data?.issueDate || data?.registrationDate || data?.createdAt;
      if (!t) return 0;
      const val = t.toDate ? t.toDate().getTime() : (t.seconds ? t.seconds * 1000 : new Date(t).getTime());
      return isNaN(val) ? 0 : val;
    };
    const actA = getActivityTime(dataA);
    const actB = getActivityTime(dataB);
    if (actA !== actB) return actB - actA;

    // 7. Standard UID over offline_
    const isOfflineA = String(idA).startsWith('offline_');
    const isOfflineB = String(idB).startsWith('offline_');
    if (!isOfflineA && isOfflineB) return -1;
    if (isOfflineA && !isOfflineB) return 1;

    return 0;
  });

  return sorted[0];
};

export default function App() {
  const [view, setView] = useState<'landing' | 'register' | 'renewal' | 'login' | 'card' | 'admin' | 'operator' | 'support' | 'loading' | 'gallery' | 'verify' | 'janamail' | 'eledger' | 'change-password' | 'complete-profile'>(() => {
    if (typeof window !== 'undefined') {
      const startupParams = new URLSearchParams(window.location.search);
      // District-admin links must always win over the current page path. A link
      // shared while the admin is on /janamail must never reopen Janamail.
      if (startupParams.has('distLogin')) {
        return 'login';
      }
      const isJanamailPath = window.location.pathname.startsWith('/janamail') || 
                            window.location.pathname.endsWith('/janamail') || 
                            startupParams.get('view') === 'janamail';
      if (isJanamailPath) {
        return 'janamail';
      }
      const isELedgerPath = window.location.pathname.startsWith('/eledger') || 
                            window.location.pathname.endsWith('/eledger') || 
                            new URLSearchParams(window.location.search).get('view') === 'eledger';
      if (isELedgerPath) {
        return 'eledger';
      }
      const sp = new URLSearchParams(window.location.search);
      if (sp.get('view') === 'register' || sp.has('district') || sp.has('dist') || sp.has('d')) {
        return 'register';
      }
    }
    return 'loading';
  });
  const currentViewRef = useRef(view);
  // Device / browser Back: every screen change is a history step, so Back returns to the previous
  // screen (dashboard ⇄ form ⇄ home) instead of leaving the site. Nothing here signs the user out.
  const lastHistoryView = useRef<string | null>(null);
  const viewFromPop = useRef(false);
  useEffect(() => {
    if (view === 'loading') return;
    try {
      if (viewFromPop.current) { viewFromPop.current = false; lastHistoryView.current = view; return; }
      const state = { ...(window.history.state || {}), hcrsView: view };
      if (!lastHistoryView.current) window.history.replaceState(state, '');
      else if (lastHistoryView.current !== view) {
        // Some screens (Janamail / e-Ledger) already pushed their own URL entry: label it instead of adding another.
        const ownEntry = !window.history.state?.hcrsView && ((view === 'janamail' && window.location.pathname.startsWith('/janamail')) || (view === 'eledger' && window.location.pathname.startsWith('/eledger')));
        if (ownEntry) window.history.replaceState(state, ''); else window.history.pushState({ hcrsView: view }, '');
      }
      lastHistoryView.current = view;
    } catch { /* history API unavailable */ }
  }, [view]);
  const lastAppViewRef = useRef<string>('card');
  useEffect(() => { if (['card', 'admin', 'operator', 'support'].includes(view)) lastAppViewRef.current = view === 'support' ? 'card' : view; }, [view]);
  const userForNavRef = useRef<any>(null);
  useEffect(() => {
    const NEEDS_LOGIN = ['card', 'support', 'admin', 'operator', 'change-password', 'complete-profile'];
    const onPop = (e: PopStateEvent) => {
      let target: string | undefined = e.state?.hcrsView;
      if (!target) {
        const path = window.location.pathname;
        target = path.startsWith('/janamail') ? 'janamail' : path.startsWith('/eledger') ? 'eledger' : 'landing';
      }
      if (target === 'loading') target = 'landing';
      if (NEEDS_LOGIN.includes(target) && !userForNavRef.current) target = 'landing';
      if (target === 'admin' && lastAppViewRef.current !== 'admin') target = lastAppViewRef.current;
      viewFromPop.current = true;
      setView(target as any);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // If a renewal payment's checkout callback was lost (UPI app reloaded the page), finish it now.
  useEffect(() => {
    let cancelled = false;
    const t = window.setTimeout(async () => {
      const r = await reconcilePendingRenewal();
      if (cancelled) return;
      if (r === 'recorded') {
        toast.success('നിങ്ങളുടെ renewal പണമടവ് രേഖപ്പെടുത്തി. കാലാവധി പുതുക്കി. (Your renewal payment has been recorded.)', { duration: 8000 });
        window.setTimeout(() => window.location.reload(), 3000);
      }
    }, 2500);
    return () => { cancelled = true; window.clearTimeout(t); };
  }, []);

  useEffect(() => {
    currentViewRef.current = view;
  }, [view]);

  const [user, setUser] = useState<UserProfile | null>(null);
  userForNavRef.current = user;
  useEffect(() => {
    if (!user || view !== 'admin') return;
    const mainAccount = isMainAdminAccount(auth.currentUser?.email);
    const entry = resolveDistrictFromSlugOrCode(sessionStorage.getItem('hcrs_district_intent'));
    if (mainAccount && !entry) return;
    const assignedDistrict = getDistrictAdminDistrict(auth.currentUser?.email) || user.district || (mainAccount ? entry : null);
    setView(assignedDistrict || user.role === 'operator' ? 'operator' : 'card');
  }, [user, view]);

  const [verifiedMember, setVerifiedMember] = useState<UserProfile | null>(null);
  // The member list is cached only in IndexedDB. The old localStorage copy was too small for
  // ~8,700 members, so it held a stale partial list (e.g. 6,632) that blocked the full copy.
  const [members, setMembers] = useState<UserProfile[]>(() => {
    try { localStorage.removeItem('hcrs_cached_members_list'); } catch {}
    return [];
  });

  // True once the local (IndexedDB) copy of the member list has been checked. The admin
  // dashboard must wait for this before deciding to download all ~8,500 members again.
  const [membersCacheChecked, setMembersCacheChecked] = useState(false);

  // Fast IndexedDB loader for massive offline datasets (~8,000 members)
  useEffect(() => {
    idbGet<UserProfile[]>('hcrs_cached_members_list').then((cached) => {
      if (cached && Array.isArray(cached) && cached.length > 0) {
        setMembers((prev) => (prev.length < cached.length ? cached : prev));
      }
    }).catch(() => {}).finally(() => setMembersCacheChecked(true));
  }, []);

  const [districtQuotas, setDistrictQuotas] = useState<Record<string, number>>(() => {
    try {
      const cachedTotals = localStorage.getItem('hcrs_cached_district_quotas_totals');
      if (cachedTotals) return JSON.parse(cachedTotals);
    } catch (e) {}
    return {};
  });
  const [districtQuotasUsed, setDistrictQuotasUsed] = useState<Record<string, number>>(() => {
    try {
      const cachedUsed = localStorage.getItem('hcrs_cached_district_quotas_used');
      if (cachedUsed) return JSON.parse(cachedUsed);
    } catch (e) {}
    return {};
  });
  const [orgSettings, setOrgSettings] = useState<OrgSettings>(defaultSettings);
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [isRegistering, setIsRegistering] = useState(false);
  const [isLoggingIn, setIsLoggingIn] = useState(false);
  const [showCelebration, setShowCelebration] = useState(false);
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [isScreenshotMode, setIsScreenshotMode] = useState(false);
  const [prefilledMobile, setPrefilledMobile] = useState('');
  const [hasSubmittedClaim, setHasSubmittedClaim] = useState(false);
  const [submittedClaimsCount, setSubmittedClaimsCount] = useState(0);
  const [userSubmittedClaims, setUserSubmittedClaims] = useState<any[]>([]);
  const [selectedCardClaimTab, setSelectedCardClaimTab] = useState<number>(-1);
  const [isPreviewingClaim, setIsPreviewingClaim] = useState(false);
  const [previewModalClaimIndex, setPreviewModalClaimIndex] = useState<number>(-1);
  // Member dashboard UI toggles (layout only)
  const [showIdCard, setShowIdCard] = useState(false);
  const [showAllPrintMenu, setShowAllPrintMenu] = useState(false);
  const [showFormBreakdown, setShowFormBreakdown] = useState(false);
  const [openFormMenuKey, setOpenFormMenuKey] = useState<string | null>(null);
  const [serialCards, setSerialCards] = useState<SerialCardData[] | null>(null);
  useEffect(() => {
    const onCards = (e: Event) => { const d = (e as CustomEvent).detail; if (Array.isArray(d)) setSerialCards(d); };
    window.addEventListener('hcrs:serial-cards', onCards);
    return () => window.removeEventListener('hcrs:serial-cards', onCards);
  }, []);
  const [showAccountMenu, setShowAccountMenu] = useState(false);
  const [showFormVideo, setShowFormVideo] = useState(false);

  // Dedicated handlers for Individual and Combined Claim actions on Profile Page
  const handleViewSingleClaim = (claim: any) => {
    if (!claim) return;
    const idx = userSubmittedClaims.findIndex(c => 
      (c.id && claim.id && c.id === claim.id) || 
      (c.relation && claim.relation && c.relation.toLowerCase() === claim.relation.toLowerCase())
    );
    const targetIdx = idx >= 0 ? idx : 0;
    setPreviewModalClaimIndex(targetIdx);
    setSelectedCardClaimTab(targetIdx);
    setIsPreviewingClaim(true);
  };

  const handlePrintSingleClaim = (claim: any) => {
    if (!claim) return;
    printCourtClaimReport(claim, user);
  };

  const handleDownloadSingleClaimPdf = (claim: any) => {
    if (!claim) return;
    downloadCourtClaimPdf(claim, user);
  };

  const handleViewAllClaims = () => {
    setPreviewModalClaimIndex(-1);
    setSelectedCardClaimTab(-1);
    setIsPreviewingClaim(true);
  };

  const handlePrintAllClaims = () => {
    if (!userSubmittedClaims || userSubmittedClaims.length === 0) return;
    printCourtComboReport(user, userSubmittedClaims);
  };

  const handleDownloadAllClaimsPdf = () => {
    if (!userSubmittedClaims || userSubmittedClaims.length === 0) return;
    downloadCourtComboPdf(user, userSubmittedClaims);
  };
  const [claimRefreshTrigger, setClaimRefreshTrigger] = useState(0);
  const [isQuotaExceeded, setIsQuotaExceeded] = useState(false);
  const [isSyncingDocs, setIsSyncingDocs] = useState(false);
  const isSyncingRef = useRef(false);
  const hasInitialSyncedRef = useRef(false);
  const lastAuthUserUidRef = useRef<string | null>(null);
  // A profile snapshot may trigger UID/profile healing. Guard that write so the
  // write's own snapshot cannot start an uncontrolled read/write feedback loop.
  const healedProfileUidsRef = useRef<Set<string>>(new Set());
  const profileHealingInFlightRef = useRef<Set<string>>(new Set());

  const refreshMembersList = useCallback(async (customUser?: UserProfile, isManual: boolean = false) => {
    const activeUser = customUser || user;
    if (!activeUser) return;
    const isAdmin = activeUser.role === 'admin' || activeUser.isAdmin;
    const isOperator = activeUser.role === 'operator';
    if (!isAdmin && !isOperator) return;

    if (isSyncingRef.current) return;
    isSyncingRef.current = true;
    setIsSyncingDocs(true);

    const loadingToast = isManual ? 'syncing_db_entries' : undefined;
    if (isManual) {
      toast.loading('ഡാറ്റാബേസ് വിവരങ്ങൾ ശേഖരിക്കുന്നു (Syncing database entries)...', { id: loadingToast });
    }

    if (activeUser.uid === 'offline_admin') {
      try {
        const response = await authenticatedFetch('/api/local-backup-users');
        if (!response.ok) throw new Error('Local API failed');
        const data = await response.json();
        setMembers(data);
        if (isManual) {
          toast.success('Local Offline Backup database loaded successfully.', { id: loadingToast });
        }
      } catch (err: any) {
        console.error("Local backup load failed:", err);
        if (isManual) {
          toast.error('Failed to reload local backup.', { id: loadingToast });
        }
      } finally {
        setIsSyncingDocs(false);
        isSyncingRef.current = false;
      }
      return;
    }

    // Immediate IndexedDB pre-hydration if members is currently empty
    try {
      const existingIdb = await idbGet<UserProfile[]>('hcrs_cached_members_list');
      if (existingIdb && Array.isArray(existingIdb) && existingIdb.length > 0) {
        const entryDistrict = resolveDistrictFromSlugOrCode(sessionStorage.getItem('hcrs_district_intent'));
        const district = getDistrictAdminDistrict(auth.currentUser?.email) || (isMainAdminAccount(auth.currentUser?.email) ? entryDistrict : null) || activeUser.district;
        const scopedCache = isMainAdminAccount(auth.currentUser?.email, activeUser) && !entryDistrict ? existingIdb : existingIdb.filter(member => district && isDistrictMatch(member.district, district));
        setMembers(prev => prev.length === 0 ? scopedCache : prev);
      }
    } catch {}

    try {
      const currentEmail = (activeUser.email || '').toLowerCase().trim();
      const isSuperAdminEmail = MAIN_ADMINS.some(e => e.toLowerCase() === currentEmail);
      const isMasterAdmin = isMainAdminAccount(auth.currentUser?.email, activeUser) && !sessionStorage.getItem('hcrs_district_intent');
      const userNormDist = getDistrictAdminDistrict(auth.currentUser?.email) || (isMainAdminAccount(auth.currentUser?.email) ? resolveDistrictFromSlugOrCode(sessionStorage.getItem('hcrs_district_intent')) : null) || normalizeDistrictCode(activeUser.district);

      let cleanList: UserProfile[] = [];
      let fetchSuccess = false;

      // Tier 1: Fast server-side cached endpoint (returns in ~100ms)
      try {
        const apiRes = await authenticatedFetch(`/api/database/members${isManual ? '?fresh=true' : ''}`);
        if (apiRes.ok) {
          const apiJson = await apiRes.json();
          if (apiJson.success && Array.isArray(apiJson.data) && apiJson.data.length > 0) {
            const rawMembers = apiJson.data.filter((u: any) => {
              const isMainAdmin = MAIN_ADMINS.some(e => e.toLowerCase() === (u.email || '').toLowerCase());
              return !isMainAdmin;
            });

            if (isMasterAdmin) {
              cleanList = rawMembers;
            } else if (userNormDist) {
              cleanList = rawMembers.filter((u: any) => normalizeDistrictCode(u.district) === userNormDist);
            } else {
              cleanList = rawMembers.filter((u: any) => u.registeredBy === activeUser.uid);
            }
            fetchSuccess = true;
          }
        }
      } catch (apiErr) {
        console.warn("Fast API members fetch notice:", apiErr);
      }

      // Tier 2: Direct Firestore query fallback
      if (!fetchSuccess) {
        let q;
        if (isMasterAdmin) {
          q = query(collection(db, 'users'));
        } else if (userNormDist) {
          q = query(collection(db, 'users'), where('district', '==', userNormDist));
        } else {
          q = query(collection(db, 'users'), where('registeredBy', '==', activeUser.uid));
        }

        try {
          const snapshot = await getDocs(q);
          let list = snapshot.docs
            .map(docSnap => ({ ...(docSnap.data() as any), uid: docSnap.id } as UserProfile))
            .filter(u => {
              const isMainAdmin = MAIN_ADMINS.some(e => e.toLowerCase() === (u.email || '').toLowerCase());
              return !isMainAdmin;
            });

          // If district query returned 0 due to Firestore index or field discrepancies, fallback to full query and client filter
          if (list.length === 0 && userNormDist) {
            const allSnap = await getDocs(query(collection(db, 'users')));
            list = allSnap.docs
              .map(docSnap => ({ ...(docSnap.data() as any), uid: docSnap.id } as UserProfile))
              .filter(u => {
                const isMainAdmin = MAIN_ADMINS.some(e => e.toLowerCase() === (u.email || '').toLowerCase());
                return !isMainAdmin && normalizeDistrictCode(u.district) === userNormDist;
              });
          }

          cleanList = [...list];
          fetchSuccess = true;
        } catch (err: any) {
          console.warn("Direct Firestore getDocs notice, checking cache...", err);
          const cached = await idbGet<UserProfile[]>('hcrs_cached_members_list');
          if (cached && Array.isArray(cached) && cached.length > 0) {
            cleanList = isMasterAdmin ? cached : cached.filter(u => !userNormDist || normalizeDistrictCode(u.district) === userNormDist);
            toast.warning('താൽക്കാലികമായി ഡാറ്റാബേസ് കണക്ഷൻ തടസ്സപ്പെട്ടു: മുൻപ് സേവ് ചെയ്ത വിവരങ്ങൾ ലോഡ് ചെയ്തു.', { id: loadingToast, duration: 6000 });
          } else {
            throw err;
          }
        }
      }

      // Persist to IndexedDB
      try {
        await idbSet('hcrs_cached_members_list', cleanList);
        await idbSet('hcrs_members_sync_meta', { lastFullSync: Date.now(), lastDeltaSync: Date.now(), v: MEMBERS_CACHE_VERSION });
      } catch (idbErr) {
        console.warn("IndexedDB cache save notice:", idbErr);
      }

      // AUDIT NOTE: Duplicate Life Member detection is logged only.
      // No automatic deletion is performed to protect production data.
      const life1s = cleanList.filter(u => u.membership_type === 'LIFE_MEMBER' && u.serialNo === 1);
      if (life1s.length > 1) {
        console.warn("Database Notice: Found duplicate Life Members with serialNo = 1. Manual review recommended:", life1s.map(l => l.uid));
      }

      setMembers(cleanList);
      if (isManual) {
        toast.success(`ഡാറ്റാബേസിൽ നിന്ന് ${cleanList.length} അംഗങ്ങളുടെ വിവരങ്ങൾ വിജയകരമായി സിങ്ക് ചെയ്തു. (Synchronized ${cleanList.length} database entries)`, { id: loadingToast });
      }
    } catch (err: any) {
      console.error("Members fetch error during refresh:", err);
      const errMsg = err?.message || String(err);
      if (errMsg.toLowerCase().includes('quota') || errMsg.toLowerCase().includes('resource-exhausted')) {
        setIsQuotaExceeded(true);
      }
      if (isManual) {
        toast.error('ഡാറ്റാബേസ് സിങ്ക് പരാജയപ്പെട്ടു. ദയവായി വീണ്ടും ശ്രമിക്കുക.', { id: loadingToast });
      }
      handleFirestoreError(err, OperationType.GET, 'users');
    } finally {
      setIsSyncingDocs(false);
      isSyncingRef.current = false;
    }
  }, [user]);

  // ---- INCREMENTAL MEMBER SYNC ------------------------------------------------------
  // Opening the dashboard shows the locally stored list instantly and then downloads ONLY
  // members who were added/changed since the last sync (a handful of documents) instead of
  // all ~8,500. A full download happens only the first time, when the local copy is older
  // than FULL_SYNC_MAX_AGE_MS, or when the admin presses "Sync DB".
  const FULL_SYNC_MAX_AGE_MS = 24 * 60 * 60 * 1000;
  const MEMBERS_CACHE_VERSION = 2; // bump to force one fresh full download on every device
  const deltaSyncDoneForUidRef = useRef<string | null>(null);

  const timestampToMillis = (v: any): number => {
    if (!v) return 0;
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (typeof v.toDate === 'function') return v.toDate().getTime();
    const sec = v.seconds ?? v._seconds;
    if (typeof sec === 'number') return sec * 1000;
    const t = new Date(v).getTime();
    return Number.isNaN(t) ? 0 : t;
  };

  const syncMembersDelta = useCallback(async (activeUser: UserProfile, currentMembers: UserProfile[]) => {
    const meta = await idbGet<{ lastFullSync?: number; lastDeltaSync?: number; v?: number }>('hcrs_members_sync_meta').catch(() => null);
    const now = Date.now();
    if (!meta?.lastFullSync || meta.v !== MEMBERS_CACHE_VERSION || now - meta.lastFullSync > FULL_SYNC_MAX_AGE_MS) {
      // Too old (or never synced): do one full refresh in the background, without blocking the screen.
      refreshMembersList(activeUser);
      return;
    }
    const since = Math.max(0, (meta.lastDeltaSync || meta.lastFullSync) - 2 * 60 * 1000); // 2 min overlap for safety
    const newestKnown = currentMembers.reduce((max, m: any) => Math.max(max, timestampToMillis(m.registrationDate)), 0);
    const sinceRegistration = Math.max(0, Math.min(since, newestKnown ? newestKnown - 60 * 1000 : since));
    const usersRef = collection(db, 'users');
    const [newSnap, changedSnap] = await Promise.all([
      getDocs(query(usersRef, where('registrationDate', '>', Timestamp.fromMillis(sinceRegistration)))),
      getDocs(query(usersRef, where('updatedAt', '>', Timestamp.fromMillis(since))))
    ]);
    const changed = new Map<string, UserProfile>();
    [...newSnap.docs, ...changedSnap.docs].forEach(d => changed.set(d.id, { ...(d.data() as any), uid: d.id } as UserProfile));

    // Keep the same visibility rules as the full refresh.
    const email = auth.currentUser?.email;
    const entryDistrict = resolveDistrictFromSlugOrCode(sessionStorage.getItem('hcrs_district_intent'));
    const isMaster = isMainAdminAccount(email, activeUser) && !entryDistrict;
    const scopeDistrict = getDistrictAdminDistrict(email) || (isMainAdminAccount(email) ? entryDistrict : null);
    const visible = Array.from(changed.values()).filter(u => {
      if (MAIN_ADMINS.some(e => e.toLowerCase() === (u.email || '').toLowerCase())) return false;
      if (isMaster) return true;
      if (scopeDistrict) return normalizeDistrictCode(u.district) === scopeDistrict;
      return (u as any).registeredBy === activeUser.uid;
    });

    if (visible.length > 0) {
      let merged: UserProfile[] = [];
      setMembers(prev => {
        const byUid = new Map(prev.map(m => [m.uid, m] as [string, UserProfile]));
        visible.forEach(u => byUid.set(u.uid, u));
        merged = Array.from(byUid.values());
        return merged;
      });
      try { await idbSet('hcrs_cached_members_list', merged); } catch {}
    }
    try { await idbSet('hcrs_members_sync_meta', { lastFullSync: meta.lastFullSync, lastDeltaSync: now, v: MEMBERS_CACHE_VERSION }); } catch {}

    // Safety check (main admin only): if the local list is clearly smaller than the database,
    // download the full list once in the background. A count query costs ~1 read per 1,000 members.
    if (isMaster) {
      try {
        const total = (await getCountFromServer(collection(db, 'users'))).data().count;
        const localCount = (await idbGet<UserProfile[]>('hcrs_cached_members_list'))?.length || 0;
        if (total - localCount > MAIN_ADMINS.length + 5) refreshMembersList(activeUser);
      } catch (e) { console.warn('Member count check notice:', e); }
    }
  }, [refreshMembersList]);

  // Auto-sync members when an admin or operator enters the dashboard
  useEffect(() => {
    if ((view === 'admin' || view === 'operator') && user) {
      if (!membersCacheChecked) return; // wait for the local copy before deciding what to download
      if (members.length === 0) {
        if (!isSyncingRef.current) refreshMembersList(user);
      } else if (deltaSyncDoneForUidRef.current !== user.uid && !isSyncingRef.current) {
        deltaSyncDoneForUidRef.current = user.uid;
        syncMembersDelta(user, members).catch(err => {
          console.warn('Incremental members sync notice:', err);
          deltaSyncDoneForUidRef.current = null;
        });
      }
    }
  }, [view, user, members.length, membersCacheChecked, refreshMembersList, syncMembersDelta]);

  useEffect(() => {
    const handleQuota = () => {
      setIsQuotaExceeded(true);
    };
    window.addEventListener('firestore-quota-exceeded', handleQuota);
    return () => window.removeEventListener('firestore-quota-exceeded', handleQuota);
  }, []);

  useEffect(() => {
    if (!user) {
      setUserSubmittedClaims([]);
      setSubmittedClaimsCount(0);
      setHasSubmittedClaim(false);
      return;
    }

    // The profile may lack a mobile (duplicate cleanup / Google login): fall back to the login e-mail <mobile>@hcrs.society.
    const loginEmailMobile = ((String(auth.currentUser?.email || (user as any).email || '').match(/^(\d{10})@hcrs\.society$/)) || [])[1] || '';
    const rawMobile = String(user.mobile || loginEmailMobile || '').replace(/\D/g, '');
    const cleanMobile = rawMobile.length >= 10 ? rawMobile.slice(-10) : rawMobile;
    const offlineUid = cleanMobile ? `offline_${cleanMobile}` : '';
    const activeUid = user.uid || '';

    const normalizeMobile = (value: any) => {
      const digits = String(value ?? '').replace(/\D/g, '');
      return digits.length >= 10 ? digits.slice(-10) : digits;
    };
    const currentMembershipId = String(user.membershipId || '').trim().toLowerCase();
    const claimBelongsToCurrentUser = (claim: any) => {
      if (!claim || claim.recordType === 'janamail_submission') return false;
      const relation = String(claim.relation || '').trim().toLowerCase();
      const claimUid = String(claim.uid || '').trim();
      const claimMembershipId = String(claim.membershipId || '').trim().toLowerCase();
      const explicitSelfMobiles = [
        claim.individualMobile, claim.selfMobile, claim.primaryMobile, claim.mainMemberMobile,
        claim.applicantMobile, claim.memberMobile, claim.userMobile
      ].map(normalizeMobile).filter((v: string) => v.length === 10);

      // A Self claim carrying another person's explicit mobile must never appear
      // in the current member dashboard, even if a historical UID was contaminated.
      if (relation === 'self' && cleanMobile && explicitSelfMobiles.some((m: string) => m !== cleanMobile)) {
        return false;
      }

      const uidMatch = (!!activeUid && claimUid === activeUid) || (!!auth.currentUser?.uid && claimUid === auth.currentUser.uid);
      const offlineUidMatch = !!offlineUid && claimUid === offlineUid;
      const membershipMatch = !!currentMembershipId && claimMembershipId === currentMembershipId;
      const ownerMobile = normalizeMobile(claim.userMobile);
      const mobileMatch = !!cleanMobile && ownerMobile === cleanMobile;
      return uidMatch || offlineUidMatch || membershipMatch || mobileMatch;
    };
    // One form per family slot; deleted / double-submitted copies are not shown or counted.
    const filterOwnedClaims = (claims: any[]) => collapseDuplicateClaims(claims.filter(claimBelongsToCurrentUser));

    // Fast initial check with getDocs for quick load
    async function checkClaimSubmission() {
      try {
        const queryPromises = [];

        if (activeUid) {
          queryPromises.push(
            getDocs(query(collection(db, 'claims'), where('uid', '==', activeUid)))
              .catch(err => {
                console.warn("checkClaimSubmission activeUid query notice:", err);
                return null;
              })
          );
        }
        if (auth.currentUser?.uid && auth.currentUser.uid !== activeUid) {
          queryPromises.push(getDocs(query(collection(db, 'claims'), where('uid', '==', auth.currentUser.uid))).catch(() => null));
        }
        if (offlineUid) {
          queryPromises.push(
            getDocs(query(collection(db, 'claims'), where('uid', '==', offlineUid)))
              .catch(err => {
                console.warn("checkClaimSubmission offlineUid query notice:", err);
                return null;
              })
          );
        }
        if (cleanMobile) {
          queryPromises.push(
            getDocs(query(collection(db, 'claims'), where('userMobile', '==', cleanMobile)))
              .catch(err => {
                console.warn("checkClaimSubmission cleanMobile query notice:", err);
                return null;
              })
          );
          queryPromises.push(
            getDocs(query(collection(db, 'claims'), where('userMobile', '==', `+91${cleanMobile}`)))
              .catch(err => null)
          );
          queryPromises.push(
            getDocs(query(collection(db, 'claims'), where('userMobile', '==', `+91 ${cleanMobile}`)))
              .catch(err => null)
          );
        }
        if (user.mobile && user.mobile !== cleanMobile) {
          queryPromises.push(
            getDocs(query(collection(db, 'claims'), where('userMobile', '==', user.mobile)))
              .catch(err => null)
          );
        }
        if (user.membershipId) {
          queryPromises.push(
            getDocs(query(collection(db, 'claims'), where('membershipId', '==', user.membershipId)))
              .catch(err => null)
          );
        }
        const numericMobile = Number(cleanMobile);
        if (cleanMobile && !isNaN(numericMobile)) {
          queryPromises.push(
            getDocs(query(collection(db, 'claims'), where('userMobile', '==', numericMobile)))
              .catch(err => {
                console.warn("checkClaimSubmission numericMobile query notice:", err);
                return null;
              })
          );
        }

        const snaps = await Promise.all(queryPromises);
        
        // Collate and deduplicate unique claims
        const claimsMap = new Map<string, any>();
        snaps.forEach(snap => {
          if (snap && !snap.empty) {
            snap.docs.forEach(docSnap => {
              claimsMap.set(docSnap.id, { id: docSnap.id, ...docSnap.data() });
            });
          }
        });

        const rawFromFirestore = claimsMap.size;
        let list = filterOwnedClaims(Array.from(claimsMap.values()));
        let serverCount = -1;
        
        // Robust server database API fallback if client Firestore queries returned empty
        if (list.length === 0) {
          try {
            const apiRes = await authenticatedFetch(`/api/database/claims?mobile=${cleanMobile}&uid=${activeUid}&membershipId=${encodeURIComponent(user.membershipId || '')}&t=${Date.now()}`);
            if (apiRes.ok) {
              const apiJson = await apiRes.json();
              if (apiJson.success && Array.isArray(apiJson.data) && apiJson.data.length > 0) {
                serverCount = apiJson.data.length;
                list = filterOwnedClaims(apiJson.data);
                if (list.length === 0) console.warn('claims from server all filtered out', apiJson.data.map((c: any) => ({ uid: c.uid, mob: c.userMobile, mid: c.membershipId || c.memberId })));
              }
            }
          } catch (apiErr) {
            console.warn("checkClaimSubmission server API fallback notice:", apiErr);
          }
        }

        setUserSubmittedClaims(list);
        setSubmittedClaimsCount(list.length);
        setHasSubmittedClaim(list.length > 0);
        try {
          if (cleanMobile || activeUid) {
            localStorage.setItem(`hcrs_user_claims_${cleanMobile || activeUid}`, JSON.stringify(list));
          }
        } catch (e) {}
      } catch (err: any) {
        const errMsg = err?.message || String(err);
        if (errMsg.toLowerCase().includes('quota') || errMsg.toLowerCase().includes('resource-exhausted')) {
          setIsQuotaExceeded(true);
        }
        console.warn("Status check notice: Database query notice:", errMsg);
      }
    }
    checkClaimSubmission();

    // Real-time onSnapshot listeners for instant UI updates when claims change
    const unsubs: Array<() => void> = [];
    if (cleanMobile) {
      const unsubMobile = onSnapshot(
        query(collection(db, 'claims'), where('userMobile', '==', cleanMobile)),
        (snap) => {
          if (!snap.empty) {
            setUserSubmittedClaims(prev => {
              const map = new Map<string, any>();
              prev.forEach(c => map.set(c.id, c));
              snap.docs.forEach(docSnap => {
                map.set(docSnap.id, { id: docSnap.id, ...docSnap.data() });
              });
              const list = filterOwnedClaims(Array.from(map.values()));
              setSubmittedClaimsCount(list.length);
              setHasSubmittedClaim(list.length > 0);
              return list;
            });
          }
        },
        (err) => console.warn("claims onSnapshot mobile notice:", err)
      );
      unsubs.push(unsubMobile);
    }
    if (activeUid) {
      const unsubUid = onSnapshot(
        query(collection(db, 'claims'), where('uid', '==', activeUid)),
        (snap) => {
          if (!snap.empty) {
            setUserSubmittedClaims(prev => {
              const map = new Map<string, any>();
              prev.forEach(c => map.set(c.id, c));
              snap.docs.forEach(docSnap => {
                map.set(docSnap.id, { id: docSnap.id, ...docSnap.data() });
              });
              const list = filterOwnedClaims(Array.from(map.values()));
              setSubmittedClaimsCount(list.length);
              setHasSubmittedClaim(list.length > 0);
              return list;
            });
          }
        },
        (err) => console.warn("claims onSnapshot uid notice:", err)
      );
      unsubs.push(unsubUid);
    }

    return () => {
      unsubs.forEach(unsub => unsub());
    };
  }, [user?.uid, user?.mobile, user?.membershipId, claimRefreshTrigger]);

  const isLifeMember = user && (
    String(user.membership_type || '').toUpperCase().includes('LIFE') ||
    String(user.membershipType || '').toUpperCase().includes('LIFE')
  );
  // A member whose ACTIVE record has an expiry date in the future is valid, even if a stale
  // `renewalPending` flag was left behind by an earlier renewal attempt/approval.
  const hasFutureExpiry = (() => {
    const e: any = user?.expiryDate;
    if (!e || user?.status !== 'active') return false;
    const t = e.toDate ? e.toDate().getTime() : (e.seconds ? e.seconds * 1000 : new Date(e).getTime());
    return !isNaN(t) && t > Date.now();
  })();
  const isExpired = user && user.role !== 'admin' && user.role !== 'operator' && !user.isAdmin && user.status !== 'pending' && !isLifeMember && (
    (user.renewalPending && !hasFutureExpiry) ||
    (() => {
      const exp = user.expiryDate || (() => {
        const reg = user.registrationDate;
        if (!reg) return null;
        const regD = reg.toDate ? reg.toDate() : (reg.seconds ? new Date(reg.seconds * 1000) : new Date(reg));
        if (isNaN(regD.getTime())) return null;
        const expD = new Date(regD);
        expD.setFullYear(expD.getFullYear() + 1);
        return expD;
      })();
      if (!exp) return true;
      const d = exp.toDate ? exp.toDate() : (exp.seconds ? new Date(exp.seconds * 1000) : new Date(exp));
      return isNaN(d.getTime()) ? true : d.getTime() < Date.now();
    })()
  );

  // Expiry date for display on the member dashboard (same source as isExpired above).
  const memberExpiryDate: Date | null = (() => {
    if (!user) return null;
    const exp: any = user.expiryDate || (() => {
      const reg: any = user.registrationDate;
      if (!reg) return null;
      const regD = reg.toDate ? reg.toDate() : (reg.seconds ? new Date(reg.seconds * 1000) : new Date(reg));
      if (isNaN(regD.getTime())) return null;
      const expD = new Date(regD);
      expD.setFullYear(expD.getFullYear() + 1);
      return expD;
    })();
    if (!exp) return null;
    const d = exp.toDate ? exp.toDate() : (exp.seconds ? new Date(exp.seconds * 1000) : new Date(exp));
    return isNaN(d.getTime()) ? null : d;
  })();
  const formatDMY = (d: Date) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;

  useEffect(() => {
    const unsub = subscribeToOrgSettings((settings) => {
      setOrgSettings(settings);
    });
    const unsubAnnouncements = subscribeToAnnouncements((data) => {
      setAnnouncements(data);
    });
    return () => {
      unsub();
      unsubAnnouncements();
    };
  }, []);
  const [isDirectManual, setIsDirectManual] = useState(() => {
    if (typeof window !== 'undefined') {
      return sessionStorage.getItem('hcrs_direct_manual') === 'true';
    }
    return false;
  });

  const [loadingStatus, setLoadingStatus] = useState<string>('Initializing...');
  const [fireStatus, setFireStatus] = useState<'online' | 'offline' | 'checking'>('checking');

  const [isGoogleLoggingIn, setIsGoogleLoggingIn] = useState(false);

  // Handle Google Auth redirect result on page load (essential for mobile browsers & fallback)
  useEffect(() => {
    getRedirectResult(auth)
      .then((result) => {
        if (result && result.user) {
          console.log("[Google Auth Redirect] Successfully authenticated as:", result.user.email);
          toast.success(`Signed in with Google as ${result.user.email}`);
        }
      })
      .catch((error) => {
        if (error && error.code !== 'auth/null-user') {
          console.error("[Google Auth Redirect Error]", {
            code: error?.code,
            message: error?.message,
            currentHostname: typeof window !== 'undefined' ? window.location.hostname : '',
            origin: typeof window !== 'undefined' ? window.location.origin : '',
            authDomain: auth.config.authDomain || (auth.app.options as any)?.authDomain,
            projectId: auth.app.options.projectId,
            error
          });
          const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
          const authDom = auth.config.authDomain || (auth.app.options as any)?.authDomain;
          const projId = auth.app.options.projectId;
          if (error?.code === 'auth/unauthorized-domain') {
            toast.error(`Google Sign-In Error (${error?.code}): Domain "${currentHost}" not authorized in project "${projId}" (AuthDomain: ${authDom}).`, { duration: 12000 });
          } else {
            toast.error(`Google Redirect Auth Error (${error?.code || 'unknown'}): ${error?.message || 'Error'}`, { duration: 10000 });
          }
        }
      });
  }, []);

  const handleGoogleLogin = async () => {
    if (isGoogleLoggingIn) return;
    setIsGoogleLoggingIn(true);
    const loadingToast = toast.loading('Connecting to Google Sign-In...');
    const currentHost = typeof window !== 'undefined' ? window.location.hostname : '';
    const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
    const activeAuthDomain = auth.config.authDomain || (auth.app.options as any)?.authDomain;
    const activeProjectId = auth.app.options.projectId;

    console.log("[Google Auth] Initiating Google Sign-In...", {
      currentHost,
      currentOrigin,
      authDomain: activeAuthDomain,
      projectId: activeProjectId
    });

    try {
      // NOTE: Do not change view to 'loading' prior to signInWithPopup to avoid losing the synchronous user-gesture token in browsers
      const result = await signInWithPopup(auth, googleProvider);
      console.log("[Google Auth] Popup authentication successful:", result.user.email);
      toast.success(`Signed in with Google as ${result.user.email || 'User'}!`, { id: loadingToast });
    } catch (error: any) {
      console.error("[Google Auth Error Details]:", {
        code: error?.code,
        message: error?.message,
        customData: error?.customData,
        currentHost,
        currentOrigin,
        authDomain: activeAuthDomain,
        projectId: activeProjectId,
        error
      });

      if (error?.code === 'auth/popup-closed-by-user' || error?.message?.includes('closed-by-user')) {
        toast.info('Google sign-in was closed or cancelled.', { id: loadingToast });
      } else if (error?.code === 'auth/unauthorized-domain' || error?.message?.includes('unauthorized-domain')) {
        toast.error(
          `Google Sign-In Error (${error?.code}): Domain "${currentHost}" is not authorized.`, 
          { 
            id: loadingToast,
            duration: 15000, 
            description: `Firebase Project: ${activeProjectId} | AuthDomain: ${activeAuthDomain}. Please ensure this domain is added to this exact project.`
          }
        );
      } else if (
        error?.code === 'auth/popup-blocked' || 
        error?.message?.includes('popup-blocked') || 
        error?.code === 'auth/cancelled-popup-request' ||
        error?.code === 'auth/operation-not-supported-in-this-environment'
      ) {
        try {
          console.log("[Google Auth] Popup was blocked or restricted. Initiating signInWithRedirect fallback...");
          toast.loading('Redirecting to Google Login...', { id: loadingToast });
          await signInWithRedirect(auth, googleProvider);
          return;
        } catch (redirErr: any) {
          console.error("[Google Auth Redirect Fallback Error]:", redirErr?.code, redirErr?.message, redirErr);
          toast.error(`Browser Popup was blocked (${redirErr?.code || 'Error'}). Please use Mobile Number & Password.`, { id: loadingToast, duration: 8000 });
        }
      } else {
        const errorMsg = error?.message || 'Google sign-in failed.';
        toast.error(`Google Sign-In Failed: [${error?.code || 'Unknown'}] ${errorMsg}`, { 
          id: loadingToast, 
          duration: 12000,
          description: `Project: ${activeProjectId} | AuthDomain: ${activeAuthDomain}`
        });
      }
    } finally {
      setIsGoogleLoggingIn(false);
    }
  };
  useEffect(() => {
    const checkConnection = async () => {
      try {
        // Attempt a network-only read to verify actual connectivity
        const { getDocFromServer } = await import('firebase/firestore');
        await getDocFromServer(doc(db, 'system', 'ping'));
        setFireStatus('online');
      } catch (err: any) {
        console.warn("Firestore connectivity check result:", err.code || err.message);
        // If we get permission-denied, it means we ARE connected to Firestore, just not authorized
        if (err.code === 'permission-denied' || err.message?.includes('permission-denied')) {
          setFireStatus('online');
        } else {
          setFireStatus('offline');
        }
      }
    };
    checkConnection();
  }, []);

  useEffect(() => {
    // Listen to district quotas
    const q = query(collection(db, 'districtQuotas'));
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const totals: Record<string, number> = {};
      const used: Record<string, number> = {};
      
      // Initialize with default 1000 registrations quota for all districts to ensure smooth out-of-the-box registrations on blank databases
      DISTRICTS.forEach(d => {
        totals[d.code] = 1000;
        used[d.code] = 0;
      });

      snapshot.forEach(doc => {
        const data = doc.data();
        const id = doc.id.toUpperCase();
        totals[id] = data.total || 0;
        used[id] = data.used || 0;
      });

      try {
        localStorage.setItem('hcrs_cached_district_quotas_totals', JSON.stringify(totals));
        localStorage.setItem('hcrs_cached_district_quotas_used', JSON.stringify(used));
      } catch (e) {
        console.warn("localStorage quota caching error:", e);
      }

      setDistrictQuotas(totals);
      setDistrictQuotasUsed(used);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, 'districtQuotas');
      try {
        const cachedTotals = localStorage.getItem('hcrs_cached_district_quotas_totals');
        const cachedUsed = localStorage.getItem('hcrs_cached_district_quotas_used');
        if (cachedTotals && cachedUsed) {
          setDistrictQuotas(JSON.parse(cachedTotals));
          setDistrictQuotasUsed(JSON.parse(cachedUsed));
        }
      } catch (e) {
        console.warn("localStorage quota retrieval fallback error:", e);
      }
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    const unsub = subscribeToOrgSettings((settings) => {
      setOrgSettings(settings);
    });
    return () => unsub();
  }, []);

  const getMemberDistrictWhatsApp = (member: UserProfile | null) => {
    if (!member) return { url: 'https://wa.me/919645934571', name: 'Kerala' };
    const rawDist = member.district || '';
    const cleanDist = rawDist.trim().toUpperCase();
    const districtObj = DISTRICTS.find(d => 
      d.code.toUpperCase() === cleanDist || 
      d.name.toUpperCase() === cleanDist ||
      cleanDist.includes(d.code.toUpperCase()) ||
      cleanDist.includes(d.name.toUpperCase())
    );
    const distCode = districtObj ? districtObj.code : rawDist;
    const distName = districtObj ? districtObj.name : (rawDist || 'Kerala');
    const assignedLink = orgSettings.districtWhatsAppLinks?.[distCode] || 
                         orgSettings.districtWhatsAppLinks?.[rawDist] || 
                         orgSettings.districtWhatsAppLinks?.[distName];
    const isActive = (orgSettings.districtWhatsAppActive?.[distCode] !== false) &&
                     (orgSettings.districtWhatsAppActive?.[rawDist] !== false);

    if (assignedLink && isActive) {
      let finalUrl = assignedLink.trim();
      if (!finalUrl.startsWith('http://') && !finalUrl.startsWith('https://')) {
        const digits = finalUrl.replace(/\D/g, '');
        finalUrl = digits.length === 10 ? `https://wa.me/91${digits}` : `https://wa.me/${digits}`;
      }
      return { url: finalUrl, name: distName };
    }
    return { url: 'https://wa.me/919645934571', name: distName };
  };

  useEffect(() => {
    if (view === 'card' && showCelebration) {
      const timer = setTimeout(() => {
        setShowCelebration(false);
      }, 7000); // 7 seconds of joy
      return () => clearTimeout(timer);
    }
  }, [view, showCelebration]);

  const [isMagicLink, setIsMagicLink] = useState(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const hasPathVerify = window.location.pathname.startsWith('/verify/');
      return params.has('memberId') || hasPathVerify;
    }
    return false;
  });
  
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    let memberId = params.get('memberId');
    const distLogin = params.get('distLogin');
    
    // Automatically support route path verification /verify/MEMBER_ID
    if (!memberId && typeof window !== 'undefined' && window.location.pathname.startsWith('/verify/')) {
      const pathParts = window.location.pathname.split('/verify/');
      if (pathParts[1] && pathParts[1].trim()) {
        memberId = pathParts[1].trim();
      }
    }
    
    if (distLogin) {
      console.log("District login intent detected:", distLogin);
      // Store the intent to guide the user to the correct dashboard after login
      const districtIntent = resolveDistrictFromSlugOrCode(distLogin);
      if (!districtIntent) { setView('login'); return; }
      sessionStorage.setItem('hcrs_district_intent', districtIntent);
      sessionStorage.setItem('hcrs_direct_manual', 'true');
      setIsDirectManual(true);
      
      // We don't automatically log in, but we skip the landing page
      setView('login');
      
      // Sign out any active session to make sure the user is presented with the correct prefilled district login credentials
      signOut(auth)
        .then(() => {
          console.log("Logged out active user for new district login intent:", distLogin);
          setUser(null);
        })
        .catch(err => {
          console.error("Sign-out failed during district link redirect:", err);
        });
      
      // Clean up the URL so the distLogin query param doesn't stay in the address bar
      window.history.replaceState({}, document.title, '/');
    }

    if (memberId) {
      console.log("Found memberId in URL/Path:", memberId);
      const fetchMemberForPreview = async () => {
        try {
          const docRef = doc(db, 'users', memberId);
          const docSnap = await getDoc(docRef);
          if (docSnap.exists()) {
            const memberData = { ...docSnap.data(), uid: docSnap.id } as UserProfile;
            setVerifiedMember(memberData);
            setView('verify');
            toast.success(`മെമ്പർ കാർഡ് വിജയിച്ചു വെരിഫൈ ചെയ്തിട്ടുണ്ട്: ${memberData.name}`);
            
            // Clean up the URL so the ID/route doesn't stay in the address bar
            window.history.replaceState({}, document.title, '/');
          } else {
            console.log("Member not found for magic link");
            setIsMagicLink(false);
          }
        } catch (error) {
          console.error("Error fetching member via link:", error);
          setIsMagicLink(false);
        }
      };
      fetchMemberForPreview();
    }
  }, []);

  useEffect(() => {
    // Safety check: If still loading after 15 seconds, fallback to landing to avoid black hole loops
    const timer = setTimeout(() => {
      if (view === 'loading') {
        console.log("Loading timeout: Falling back to landing");
        toast.info("സെഷൻ ടൈം-ഔട്ട് ആയി. ദയവായി വീണ്ടും ശ്രമിക്കുക. (Connection timed out)");
        setIsMagicLink(false);
        setView('landing');
      }
    }, 15000); // 15 seconds is more than enough
    return () => clearTimeout(timer);
  }, [view]);

  useEffect(() => {
    let unsubscribeMembers: (() => void) | null = null;
    let unsubscribeUser: (() => void) | null = null;

    const unsubscribeAuth = onAuthStateChanged(auth, async (authUser) => {
      console.log("Auth State Changed:", authUser?.email, "Current View Ref:", currentViewRef.current);
      
      if (isRegistering) {
        console.log("Auth change ignored: isRegistering is true");
        return;
      }

      if (!authUser) {
        console.log("No authenticated user found.");
        hasInitialSyncedRef.current = false;
        lastAuthUserUidRef.current = null;
        healedProfileUidsRef.current.clear();
        profileHealingInFlightRef.current.clear();
        if (!isMagicLink) {
          setUser(null);
          setMembers([]);
          if (unsubscribeMembers) { unsubscribeMembers(); unsubscribeMembers = null; }
          if (unsubscribeUser) { unsubscribeUser(); unsubscribeUser = null; }
          const curUrl = new URLSearchParams(window.location.search);
          const allowedUnauthViews = ['landing', 'login', 'register', 'renewal', 'gallery', 'verify', 'janamail', 'eledger'];
          if (!allowedUnauthViews.includes(currentViewRef.current) && !curUrl.has('memberId')) {
            if (curUrl.get('view') === 'register' || curUrl.has('district') || curUrl.has('dist') || curUrl.has('d')) {
              setView('register');
            } else {
              setView('landing');
            }
          }
        }
        return;
      }

      setLoadingStatus('Handshake Verified...');
      if (lastAuthUserUidRef.current !== authUser.uid) {
        hasInitialSyncedRef.current = false;
        lastAuthUserUidRef.current = authUser.uid;
      }
      const currentEmail = (authUser.email || '').toLowerCase().trim();
      const isSuperAdminEmail = MAIN_ADMINS.includes(currentEmail);
      const isSecondAdminEmail = SECOND_ADMINS.some(email => email.toLowerCase() === currentEmail);
      const isAdminEmail = isSuperAdminEmail || isSecondAdminEmail;

      // FAST PATH FOR ADMINS: 
      // If we know this is an admin, don't wait for Firestore to show the dashboard.
      // This prevents the 20s timeout from kicking in if Firestore is slow or doc is large.
      if (isAdminEmail) {
        console.log("Admin detected, prepping immediate view transition...");
        const strictDistrict = getStrictDistrictFromEmail(currentEmail);
        const distObj = DISTRICTS.find(d => d.code === strictDistrict);
        const dName = distObj ? distObj.name : '';
        const placeholderAdmin: any = {
           uid: authUser.uid,
           name: isSuperAdminEmail ? 'Main Admin' : (dName ? `${dName} District Admin` : 'Admin'),
           email: authUser.email || '',
           role: isSuperAdminEmail ? 'admin' : 'operator',
           isAdmin: isSuperAdminEmail,
           status: 'active',
           district: strictDistrict || ''
        };
        setUser(placeholderAdmin);
        if (currentViewRef.current !== 'register') {
          if (isSuperAdminEmail) setView('admin');
          else setView('operator'); // Second admins go to operator (district) view by default unless approved
        }
      }

      if (unsubscribeUser) { unsubscribeUser(); unsubscribeUser = null; }
      if (unsubscribeMembers) { unsubscribeMembers(); unsubscribeMembers = null; }

      console.log("User is authenticated, fetching profile listener for UID:", authUser.uid);
      setLoadingStatus('Syncing Profile...');

      // Fast pre-render/offline fallback from localStorage
      try {
        const cached = localStorage.getItem(`hcrs_cached_user_${authUser.uid}`);
        if (cached) {
          const cachedData = JSON.parse(cached) as UserProfile;
          setUser(cachedData);
          if (currentViewRef.current !== 'register' && currentViewRef.current !== 'renewal' && currentViewRef.current !== 'janamail') {
            const isAdm = isMainAdminAccount(currentEmail, cachedData);
            const isOp = (cachedData.role === 'operator' || isSecondAdminEmail) && !isAdm;
            const isMustChange = false;
            const isMustComplete = !isAdm && !isOp && !isMustChange && (
              cachedData.mustCompleteProfile === true && !cachedData.name && !cachedData.membershipId
            );

            if (isAdm) {
              setView('admin');
            } else if (isOp) {
              setView('operator');
            } else if (isMustChange) {
              setView('change-password');
            } else if (isMustComplete) {
              setView('complete-profile');
            } else {
              setView('card');
            }
          }
        }
      } catch (e) {
        console.error("Fast pre-render load failed:", e);
      }

      unsubscribeUser = onSnapshot(doc(db, 'users', authUser.uid), async (docSnap) => {
        let userData: UserProfile | null = null;
        console.log("Profile Snapshot Received. Exists:", docSnap.exists());
        
        if (docSnap.exists()) {
          setLoadingStatus('Finalizing Access...');
          // Authentication document ID is the canonical profile identity. Do not
          // allow a stale legacy/imported uid field to break receipts or updates.
          let freshData = { ...docSnap.data(), uid: authUser.uid } as UserProfile;
          
          if (freshData.status === 'deleted' && !isAdminEmail) {
            // A deleted duplicate login record must not lock out a person who still has a genuine record
            // under the same mobile: ask the server to restore it from that record first.
            let resolveNote = '';
            try {
              const rr = await authenticatedFetch('/api/profile/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
              const rj = await rr.json().catch(() => ({}));
              if (rj?.restored) return; // the snapshot fires again with the restored profile
              resolveNote = ` [${rr.status}${rj?.reason ? ' ' + rj.reason : ''}${rj?.error ? ' ' + rj.error : ''}]`;
              console.warn('Profile resolve did not restore:', rr.status, rj);
            } catch (e: any) { resolveNote = ` [resolve-error ${e?.message || ''}]`; }
            console.log("Deactivated/Deleted user logged in. Signing out...");
            signOut(auth).then(() => {
              setView('landing');
              toast.error('താങ്കളുടെ അക്കൗണ്ട് അഡ്മിൻ ഡി-ആക്റ്റീവ് ചെയ്തിരിക്കുന്നു! ദയവായി അഡ്മിനുമായി ബന്ധപ്പെടുക. (Your account is deactivated. Please contact Admin.)' + resolveNote);
            });
            return;
          }

          if (isAdminEmail || freshData.role === 'admin' || freshData.isAdmin) {
            freshData.role = (isSuperAdminEmail || freshData.isAdmin || freshData.role === 'admin') ? 'admin' : 'operator';
            freshData.isAdmin = isSuperAdminEmail || freshData.isAdmin || freshData.role === 'admin';
            freshData.status = 'active';
          }
          
          const strictDistrict = getStrictDistrictFromEmail(currentEmail);
          if (isSecondAdminEmail && strictDistrict) {
            freshData.role = 'operator';
            freshData.isAdmin = false;
            freshData.district = strictDistrict;
          }
          
          // Derive a missing admin district in memory. Snapshot listeners must stay
          // read-only; persistent profile migrations require an explicit admin action.
          if (!freshData.district) {
            let detectedDist = '';
            if (currentEmail.startsWith('hcrs')) {
              const prefix = currentEmail.split('@')[0].replace('hcrs', '').toLowerCase();
              const district = DISTRICTS.find(d => d.name.toLowerCase() === prefix);
              if (district) detectedDist = district.code;
            }
            if (detectedDist) {
              freshData.district = detectedDist;
            }
          }

          // Check if the current doc is a placeholder or expired, while a better active account exists
          if (!isAdminEmail && freshData.role !== 'admin' && !freshData.isAdmin) {
            const cleanMob = String(freshData.mobile || '').replace(/\D/g, '').slice(-10);
            const isPlaceholderOrBroken = !freshData.membershipId || freshData.name === 'Member' || freshData.name === 'undefined' || !freshData.name;
            const isPendingOrExpired = freshData.renewalPending === true || (freshData.expiryDate && (freshData.expiryDate.toDate ? freshData.expiryDate.toDate().getTime() : new Date(freshData.expiryDate).getTime()) < Date.now());

            if (
              cleanMob.length === 10 &&
              (isPlaceholderOrBroken || isPendingOrExpired) &&
              !healedProfileUidsRef.current.has(authUser.uid) &&
              !profileHealingInFlightRef.current.has(authUser.uid)
            ) {
              profileHealingInFlightRef.current.add(authUser.uid);
              try {
                // Server-side resolve: copies a valid renewal from a duplicate/legacy document onto this
                // login document (Admin SDK, not limited by the public query rules). The snapshot then updates.
                if (isPendingOrExpired) {
                  try {
                    const rr = await authenticatedFetch('/api/profile/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
                    const rj = await rr.json().catch(() => ({}));
                    if (rj?.changed) { healedProfileUidsRef.current.add(authUser.uid); }
                  } catch { /* fall through to client-side fallback */ }
                }
                const qMob = query(collection(db, 'users'), where('mobile', '==', cleanMob), limit(5));
                const snapMob = await getDocs(qMob);
                if (!snapMob.empty && snapMob.docs.length > 1) {
                  const bestDoc = selectBestUserDocument(snapMob.docs, cleanMob);
                  if (bestDoc && bestDoc.id !== authUser.uid) {
                    const bestData = bestDoc.data();
                    console.log(`Using legacy profile ${bestDoc.id} as a read-only display fallback for ${authUser.uid}`);
                    const healedData = {
                      ...bestData,
                      uid: authUser.uid,
                      role: bestData.role || 'member',
                      status: bestData.status || 'active'
                    };
                    freshData = healedData;
                    // Mark this resolution for the current session only. Do not write a
                    // copied profile from inside a realtime snapshot callback.
                    healedProfileUidsRef.current.add(authUser.uid);
                  }
                }
              } catch (e) {
                console.warn("Non-blocking best doc healing note:", e);
              } finally {
                profileHealingInFlightRef.current.delete(authUser.uid);
              }
            }
          }

          userData = freshData;
        } else if (isAdminEmail) {
          // Auto-detect district from email for district admins
          const strictDistrict = getStrictDistrictFromEmail(currentEmail);
          let autoDistrict = strictDistrict || '';
          if (!autoDistrict && currentEmail.startsWith('hcrs')) {
            const prefix = currentEmail.split('@')[0].replace('hcrs', '').toLowerCase();
            const district = DISTRICTS.find(d => d.name.toLowerCase() === prefix);
            if (district) autoDistrict = district.code;
          }

          const distObj = DISTRICTS.find(d => d.code === autoDistrict);
          const dName = distObj ? distObj.name : '';
          userData = {
            uid: authUser.uid,
            name: isSuperAdminEmail ? 'Main Admin' : (dName ? `${dName} District Admin` : 'Second Admin'),
            email: authUser.email || '',
            isAdmin: isSuperAdminEmail, // Only super admins get the full admin dashboard
            role: isSuperAdminEmail ? 'admin' : 'operator', 
            status: 'active',
            district: autoDistrict
          } as any;
          
        } else {
          console.warn("Profile document not found for UID:", authUser.uid, "- Initiating Dynamic UID Healing...");
          
          // --- DYNAMIC UID MISMATCH HEALING ---
          try {
            let loginMobile = '';
            if (currentEmail) {
              const prefix = currentEmail.split('@')[0];
              const match = prefix.match(/\d{10}/);
              if (match) {
                loginMobile = match[0];
              }
            }
            
            const usersRef = collection(db, 'users');
            const candidates: { field: string; value: string; desc: string }[] = [];
            
            if (loginMobile && /^\d{10}$/.test(loginMobile)) {
              candidates.push({ field: 'mobile', value: loginMobile, desc: 'extracted mobile from email prefix' });
            }
            if (currentEmail) {
              candidates.push({ field: 'email', value: currentEmail, desc: 'current auth email' });
            }
            if (loginMobile && /^\d{10}$/.test(loginMobile)) {
              candidates.push({ field: 'email', value: `${loginMobile}@hcrs-life.society`, desc: 'standard life member placeholder email' });
              candidates.push({ field: 'email', value: `${loginMobile}@hcrs.society`, desc: 'standard member placeholder email' });
            }
            if (typeof window !== 'undefined') {
              try {
                const sessionInput = sessionStorage.getItem('hcrs_login_identifier') || '';
                const sessionMobile = sessionStorage.getItem('hcrs_login_mobile') || '';
                
                if (sessionMobile && /^\d{10}$/.test(sessionMobile)) {
                  candidates.push({ field: 'mobile', value: sessionMobile, desc: 'session mobile number' });
                  candidates.push({ field: 'email', value: `${sessionMobile}@hcrs-life.society`, desc: 'session life member placeholder email' });
                  candidates.push({ field: 'email', value: `${sessionMobile}@hcrs.society`, desc: 'session placeholder email' });
                }
                if (sessionInput.trim()) {
                  const cleanedInput = sessionInput.trim();
                  candidates.push({ field: 'membershipId', value: cleanedInput, desc: 'session membershipId direct match' });
                  candidates.push({ field: 'membershipId', value: cleanedInput.toUpperCase(), desc: 'session membershipId uppercase match' });
                }
              } catch (e) {
                console.warn("Non-blocking sessionStorage read failed inside healing check:", e);
              }
            }

            const uniqueCandidates: typeof candidates = [];
            const seen = new Set<string>();
            for (const cand of candidates) {
              const key = `${cand.field}::${cand.value.toLowerCase()}`;
              if (!seen.has(key)) {
                seen.add(key);
                uniqueCandidates.push(cand);
              }
            }

            const foundDocs: any[] = [];
            for (const cand of uniqueCandidates) {
              const q = query(usersRef, where(cand.field, '==', cand.value), limit(5));
              const snap = await fetchDocsServerFirst(q);
              if (!snap.empty) {
                foundDocs.push(...snap.docs);
              }
            }
            
            if (foundDocs.length > 0) {
              const selectedDoc = selectBestUserDocument(foundDocs, loginMobile || currentEmail);
              if (selectedDoc) {
                const profileData = selectedDoc.data();
                userData = {
                  ...profileData,
                  uid: authUser.uid,
                  role: profileData.role || 'member',
                  status: profileData.status || 'active',
                  issueDate: profileData.issueDate || serverTimestamp(),
                };
                
                console.log("Dynamic UID profile resolved read-only. Document ID:", selectedDoc.id);
                
                // Preserve the matched legacy/source record. Removing it here can
                // destroy payment, renewal or claim history linked to that UID.
              }
            }
          } catch (healErr) {
            console.error("Error healing UID mismatch:", healErr);
          }

          // During new registration, Firebase Auth is created before payment and
          // the complete member profile is saved only after payment succeeds.
          // Avoid creating a blank legacy profile during this window, which can
          // incorrectly trigger Mandatory Profile Completion.
          const registrationInProgress = typeof window !== 'undefined' &&
            sessionStorage.getItem('hcrs_registration_in_progress') === 'true';
          if (!userData && !isAdminEmail && currentViewRef.current !== 'register' && !registrationInProgress) {
            console.log("Auto-initializing member profile for Google auth user:", authUser.uid, authUser.email);
            const newUserDoc: UserProfile = {
              uid: authUser.uid,
              name: authUser.displayName || 'Member',
              email: authUser.email || '',
              mobile: '',
              address: '',
              district: '',
              state: 'Kerala',
              pincode: '',
              postOffice: '',
              assemblyConstituency: '',
              bloodGroup: '',
              membershipId: '',
              isPaid: false,
              isApproved: false,
              isAdmin: false,
              serialNo: 0,
              registrationDate: serverTimestamp(),
              photoUrl: authUser.photoURL || '',
              role: 'member',
              status: 'pending', // a login alone must never create an active member
              membershipType: 'Annual',
              mustCompleteProfile: true,
              issueDate: serverTimestamp(),
            };
            // Never persist a placeholder profile from the browser: it created blank "Member" records and
            // duplicates. A real profile is only ever created by registration/payment or by an admin.
            userData = newUserDoc;
          }
        }

        if (userData) {
          // Force restrict second admin emails to their strict district
          const checkEmail = currentEmail;
          const checkSecond = SECOND_ADMINS.some(email => email.toLowerCase() === checkEmail);
          const strictDistrict = getStrictDistrictFromEmail(checkEmail);

          if (checkSecond && strictDistrict) {
            userData.district = strictDistrict;
            userData.role = 'operator';
            userData.isAdmin = false;
          }

          setUser(prev => {
            if (JSON.stringify(prev) === JSON.stringify(userData)) return prev;
            return userData;
          });

          // Cache resolved user profile in localStorage for offline/quota fallback
          try {
            localStorage.setItem(`hcrs_cached_user_${authUser.uid}`, JSON.stringify(userData));
          } catch (e) {
            console.error("Failed to cache user profile:", e);
          }
          
          const isAdmin = isMainAdminAccount(currentEmail, userData);
          const isOperator = (userData.role === 'operator' || isSecondAdminEmail) && !isAdmin;
          
          const isMustChange = false;
          // Only members whose required details are actually missing (admin / Fast Entry / imported
          // records) must complete their profile. A member who filled the full registration form
          // and paid must never be sent back to it, even if a stale mustCompleteProfile flag exists.
          const isMustComplete = !isAdmin && !isOperator && !isMustChange && userData.profileCompleted !== true && (
            !userData.address || !userData.pincode || !userData.gender || !userData.bloodGroup
          );

          // Registration creates Auth before the paid member document is saved.
          // Keep the registration screen active until handleRegistration finishes.
          const registrationStillInProgress = typeof window !== 'undefined' &&
            sessionStorage.getItem('hcrs_registration_in_progress') === 'true';
          if (!registrationStillInProgress && currentViewRef.current !== 'janamail' && currentViewRef.current !== 'eledger') {
            if (isAdmin) {
               setView('admin');
            } else if (isOperator || (isDirectManual && !isMagicLink && isOperator)) {
               setView('operator');
            } else if (isMustChange) {
               setView('change-password');
            } else if (isMustComplete) {
               setView('complete-profile');
            } else {
              const claimRedirect = typeof window !== 'undefined' ? sessionStorage.getItem('hcrs_claim_redirect') === 'true' : false;
              if (claimRedirect) {
                if (typeof window !== 'undefined') sessionStorage.removeItem('hcrs_claim_redirect');
                setView('support');
              } else if (currentViewRef.current !== 'renewal') {
                setView('card');
              }
            }
          }

          if ((isAdmin || isOperator) && !hasInitialSyncedRef.current) {
             hasInitialSyncedRef.current = true;
             refreshMembersList(userData);
          }
        }
      }, (error) => {
        console.error("Profile listen error:", error);
        handleFirestoreError(error, OperationType.GET, 'users/' + authUser.uid);

        // Fallback to localStorage on connection/quota error
        try {
          const cached = localStorage.getItem(`hcrs_cached_user_${authUser.uid}`);
          if (cached) {
            const cachedData = JSON.parse(cached) as UserProfile;
            setUser(cachedData);
            if (currentViewRef.current !== 'register' && currentViewRef.current !== 'renewal') {
              const isAdm = cachedData.role === 'admin' || cachedData.isAdmin;
              const isOp = cachedData.role === 'operator';
              const isMustChange = false;
              const isMustComplete = !isAdm && !isOp && !isMustChange && (
                cachedData.profileCompleted !== true &&
                (!cachedData.address || !cachedData.gender || !cachedData.bloodGroup)
              );

              if (isAdm) {
                setView('admin');
              } else if (isOp) {
                setView('operator');
              } else if (isMustChange) {
                setView('change-password');
              } else if (isMustComplete) {
                setView('complete-profile');
              } else {
                setView('card');
              }
            }
            const now = Date.now();
            const lastShown = (window as any)._lastDbConnectionToastTime || 0;
            if (now - lastShown > 30000) {
              (window as any)._lastDbConnectionToastTime = now;
              toast.success('താൽക്കാലികമായി ഡാറ്റാബേസ് കണക്ഷൻ ലഭ്യമായില്ല എങ്കിലും മുൻപ് ലോഡ് ചെയ്ത താങ്കളുടെ പ്രൊഫൈൽ ഇവിടെ കാണാം.', { id: 'db_connection_fallback_toast' });
            }
            return;
          }
        } catch (e) {
          console.error("Failed to parse cached user on error:", e);
        }

        if (isSuperAdminEmail) setView('admin');
        else if (!isMagicLink && currentViewRef.current !== 'register' && currentViewRef.current !== 'janamail' && currentViewRef.current !== 'eledger') setView('landing');
      });
    });

    return () => {
      unsubscribeAuth();
      if (unsubscribeUser) unsubscribeUser();
      if (unsubscribeMembers) unsubscribeMembers();
    };
  }, [isRegistering]);


  const handleAcceptTerms = () => {
    setPrefilledMobile('');
    setView('register');
  };

  const handleRenewClick = () => {
    setPrefilledMobile('');
    setView('renewal');
  };

  const handleLogout = async () => {
    const loadingToast = toast.loading('Signing out...');
    try {
      if (typeof window !== 'undefined') {
        sessionStorage.removeItem('hcrs_direct_manual');
        sessionStorage.removeItem('hcrs_district_intent');
      }
      setIsDirectManual(false);
      await signOut(auth);
      setUser(null);
      setMembers([]);
      setView('landing');
      toast.success('Signed out successfully', { id: loadingToast });
    } catch (error) {
      console.error("Logout error:", error);
      toast.error('Logout failed', { id: loadingToast });
    }
  };

  const handleLogin = async (values: { email: string, pin: string }, originView: 'login' | 'landing' = 'login'): Promise<{ success: boolean; error?: string } | boolean> => {
    const loadingToast = toast.loading('Logging you in...');
    const originalInput = (values.email || '').trim();
    const trimmedPin = (values.pin || '').trim();

    if (originalInput === 'offline_backup' && trimmedPin === '246810') {
      console.log("Local Preview Mode (Offline Backup) activated!");
      setView('loading');
      setLoadingStatus('Connecting Offline Backup...');
      try {
        const response = await authenticatedFetch('/api/local-backup-users');
        if (!response.ok) {
          throw new Error('Local backup API failed to respond.');
        }
        const data = await response.json();
        console.log(`Loaded ${data.length} users from offline backup API.`);
        setMembers(data);
        
        // Setup local fallback admin profile
        const fallbackAdmin: UserProfile = {
          uid: 'offline_admin',
          name: 'Offline Admin (ഓഫ്‌ലൈൻ പ്രിവ്യൂ)',
          email: 'admin@hcrs.society',
          mobile: '9645934571',
          role: 'admin',
          status: 'active',
          isApproved: true,
          isAdmin: true,
          district: 'MLP',
          assemblyConstituency: 'PTM',
          serialNo: 1,
          membershipId: 'HCRS-ADMIN-LOCAL'
        } as any;
        setUser(fallbackAdmin);
        setIsLoggingIn(false);
        toast.success('Offline Preview Mode Logged In! (ലോഗിൻ വിജയിച്ചു)', { id: loadingToast });
        setView('admin');
        return true;
      } catch (err: any) {
        console.error("Local backup loading failed:", err);
        setView('login');
        setIsLoggingIn(false);
        toast.error('Failed to load local backup database: ' + err.message, { id: loadingToast });
        return false;
      }
    }
    
    // Robust mobile & handle sanitization
    let sanitizedMobile = originalInput.replace(/\D/g, '');
    if (sanitizedMobile.startsWith('91') && sanitizedMobile.length === 12) {
      sanitizedMobile = sanitizedMobile.slice(2);
    } else if (sanitizedMobile.startsWith('0') && sanitizedMobile.length === 11) {
      sanitizedMobile = sanitizedMobile.slice(1);
    }
    const isMobile = /^\d{10}$/.test(sanitizedMobile);

    // Security guard: a digits-only login is always treated as a mobile-number
    // attempt. Reject anything other than a valid 10-digit Indian mobile here
    // instead of allowing it to fall through to identifier/member-ID lookup.
    const isDigitsOnlyLogin = /^\d+$/.test(originalInput);
    if (isDigitsOnlyLogin && !isMobile) {
      setIsLoggingIn(false);
      toast.error('10 അക്കമുള്ള സാധുവായ മൊബൈൽ നമ്പർ നൽകുക. (Please enter a valid 10-digit mobile number.)', { id: loadingToast });
      return false;
    }

    // Securely cache identifier for subsequent dynamic UID healing checks
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.setItem('hcrs_login_identifier', originalInput);
        if (isMobile) {
          sessionStorage.setItem('hcrs_login_mobile', sanitizedMobile);
        } else {
          sessionStorage.removeItem('hcrs_login_mobile');
        }
      } catch (e) {
        console.warn("Could not write login identifier cache to sessionStorage:", e);
      }
    }
    
    setIsLoggingIn(true);
    setLoadingStatus('Authenticating...');
    let mappedUserData: any = null;
    let storedPin = '';
    let lookupDiagnostic = '';
    let lookupError: any = null;
    try {
      let targetEmail = '';
      const usersRef = collection(db, 'users');
      let districtAdminLoginEmail = '';
      const loginIntentDistrict = resolveDistrictFromSlugOrCode(sessionStorage.getItem('hcrs_district_intent'));
      if (isMobile && loginIntentDistrict) {
        // District admin link: this mobile may be the assigned admin of this district. It can also be a
        // normal member elsewhere; nothing is duplicated, only the login account is resolved here.
        try {
          const r = await fetch('/api/auth/district-admin-login', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ district: loginIntentDistrict, mobile: sanitizedMobile })
          });
          const j = await r.json().catch(() => ({}));
          if (j?.found && j.email) districtAdminLoginEmail = String(j.email);
        } catch { /* fall back to normal login */ }
      }
      const directAdminAliasEmail = (isMobile ? ADMIN_MOBILE_ALIASES[sanitizedMobile] : undefined) || districtAdminLoginEmail || undefined;
      const isDirectAdminAlias = Boolean(directAdminAliasEmail);

      const isMainAdminBypass = (
        MAIN_ADMINS.some(email => email.toLowerCase() === originalInput.toLowerCase() || email.toLowerCase() === `${sanitizedMobile}@hcrs.society`) ||
        sanitizedMobile === '9645934571' ||
        originalInput === '9645934571'
      ) && (trimmedPin === '246810' || trimmedPin === '123456');

      if (directAdminAliasEmail) {
        // Mobile is only an alias for the existing admin Auth account. Firebase
        // still validates the exact password; no Auth user/profile is created.
        targetEmail = directAdminAliasEmail;
      } else if (isMainAdminBypass) {
        console.log("Main Admin iframe bypass activated for:", originalInput);
        targetEmail = 'admin@hcrs.society';
      } else {
        try {
          // ============================================================================
          // 1. FAST HIGH-SPEED SERVER-ASSISTED MEMBER LOOKUP (<100ms)
          // Queries Express backend with memory cache and direct Firestore access.
          // Completely resolves browser WebChannel stalls, hangs, and timeouts.
          // ============================================================================
          try {
            setLoadingStatus('Checking Member Database...');
            const ctrl = new AbortController();
            const srvTimeout = setTimeout(() => ctrl.abort(), 2000);
            const srvRes = await fetch('/api/auth/lookup-member', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ identifier: originalInput, mobile: sanitizedMobile }),
              signal: ctrl.signal
            });
            clearTimeout(srvTimeout);
            if (srvRes.ok) {
              const srvData = await srvRes.json();
              if (srvData && srvData.found && srvData.user) {
                mappedUserData = srvData.user;
                targetEmail = srvData.targetEmail || (mappedUserData.email && mappedUserData.email.includes('@') ? mappedUserData.email : `${sanitizedMobile || 'user'}@hcrs.society`);
                lookupDiagnostic = `[Lookup: Fast Engine | User: "${mappedUserData.name || 'Member'}" | Mobile: "${mappedUserData.mobile || sanitizedMobile}" | Status: Found]`;
                console.log("[HCRS Auth] High-speed server lookup successful:", mappedUserData.name, "ID:", mappedUserData.membershipId, "Email:", targetEmail);
              }
            }
          } catch (srvErr) {
            console.warn("[HCRS Auth] Server lookup fallback notice:", srvErr);
          }

          // If server lookup did not find the document, run client-side Firestore queries
          if (!mappedUserData) {
            if (isMobile) {
              setLoadingStatus('Resolving Mobile Identity...');
              const candidateDocs: any[] = [];
            
            // 1. Fast direct query: 10-digit mobile string and common country-code variations in a single in-query
            const mobileVariations = [
              sanitizedMobile,
              `+91${sanitizedMobile}`,
              `91${sanitizedMobile}`,
              `0${sanitizedMobile}`,
              `+91 ${sanitizedMobile}`
            ];

            try {
              const querySnap = await fetchDocsServerFirst(query(usersRef, where('mobile', 'in', mobileVariations), limit(5)), 2000);
              if (querySnap && !querySnap.empty) {
                candidateDocs.push(...querySnap.docs);
              }
            } catch (err: any) {
              console.error("[HCRS Diagnostic] Direct mobile in-query lookup error:", err);
              lookupError = err;
            }

            // Fallback to secondaryDb if primary returned empty
            if (candidateDocs.length === 0 && secondaryDb) {
              try {
                const secSnap = await fetchDocsServerFirst(query(collection(secondaryDb, 'users'), where('mobile', 'in', mobileVariations), limit(5)), 1500);
                if (secSnap && !secSnap.empty) {
                  candidateDocs.push(...secSnap.docs);
                }
              } catch (err: any) {}
            }

            // Fallback: Parallel check for direct Document IDs and alternate fields if in-query was empty
            if (candidateDocs.length === 0) {
              const fallbackPromises: Promise<any>[] = [
                // Direct IDs (imported/offline/keyed docs)
                (async () => {
                  const directIds = [sanitizedMobile, `hcrs_imp_${sanitizedMobile}`, `offline_${sanitizedMobile}`, `life_${sanitizedMobile}`];
                  for (const dId of directIds) {
                    try {
                      const dSnap = await fetchDocServerFirst(doc(db, 'users', dId), 1500);
                      if (dSnap && dSnap.exists()) {
                        candidateDocs.push(dSnap);
                        break;
                      }
                    } catch (e) {}
                  }
                })(),
                // Alternate field names (cleanMobile, phone, whatsapp, sponsorMobile)
                (async () => {
                  for (const altField of ['cleanMobile', 'phone', 'whatsapp', 'sponsorMobile']) {
                    try {
                      const snapAlt = await fetchDocsServerFirst(query(usersRef, where(altField, '==', sanitizedMobile), limit(5)), 1500);
                      if (snapAlt && !snapAlt.empty) {
                        candidateDocs.push(...snapAlt.docs);
                        break;
                      }
                    } catch (e) {}
                  }
                })(),
                // Email placeholder match
                (async () => {
                  try {
                    const snapEmail = await fetchDocsServerFirst(query(usersRef, where('email', '==', `${sanitizedMobile}@hcrs.society`), limit(5)), 1500);
                    if (snapEmail && !snapEmail.empty) candidateDocs.push(...snapEmail.docs);
                  } catch (e) {}
                })(),
                // Numeric variation
                (async () => {
                  if (!isNaN(Number(sanitizedMobile))) {
                    try {
                      const snapNum = await fetchDocsServerFirst(query(usersRef, where('mobile', '==', Number(sanitizedMobile)), limit(5)), 1500);
                      if (snapNum && !snapNum.empty) candidateDocs.push(...snapNum.docs);
                    } catch (e) {}
                  }
                })()
              ];
              await Promise.all(fallbackPromises);
            }

            const currentProjId = (auth.app.options as any)?.projectId || 'hcrs-membership';
            if (candidateDocs.length > 0) {
              const selectedDoc = selectBestUserDocument(candidateDocs, sanitizedMobile);
              mappedUserData = selectedDoc?.data() || candidateDocs[0].data();
              const validDocEmail = (mappedUserData.email || '').trim();
              targetEmail = validDocEmail.includes('@') ? validDocEmail : `${sanitizedMobile}@hcrs.society`;
              lookupDiagnostic = `[Firebase Project: ${currentProjId} | Firestore Collection: users | Field: mobile | Query: "${sanitizedMobile}" | Status: Found (${candidateDocs.length} matching doc(s))]`;
              console.log("[HCRS Auth] Resolved user:", mappedUserData.name, "Membership ID:", mappedUserData.membershipId, lookupDiagnostic);
            } else {
              targetEmail = `${sanitizedMobile}@hcrs.society`;
              lookupDiagnostic = `[Firebase Project: ${currentProjId} | Firestore Collection: users | Field: mobile | Query: "${sanitizedMobile}" | ${lookupError ? `Firestore Error: ${lookupError.code || lookupError.message}` : 'Status: 0 matching records in Firestore'}]`;
              console.warn(`[HCRS Auth] Lookup yielded 0 records: ${lookupDiagnostic}`);
            }
          } else {
            // Look up by membershipId first (e.g. HCRS-LIFE-KL-MLP-KOT-001)
            setLoadingStatus('Resolving Membership ID...');
            const candidateDocs: any[] = [];

            try {
              let querySnap = await fetchDocsServerFirst(query(usersRef, where('membershipId', '==', originalInput.trim()), limit(5)));
              if (!querySnap.empty) candidateDocs.push(...querySnap.docs);
              
              if (candidateDocs.length === 0) {
                const snapUpper = await fetchDocsServerFirst(query(usersRef, where('membershipId', '==', originalInput.trim().toUpperCase()), limit(5)));
                if (!snapUpper.empty) candidateDocs.push(...snapUpper.docs);
              }

              if (candidateDocs.length === 0) {
                const snapHr = await fetchDocsServerFirst(query(usersRef, where('highrichId', '==', originalInput.trim().toUpperCase()), limit(5)));
                if (!snapHr.empty) candidateDocs.push(...snapHr.docs);
              }

              if (candidateDocs.length === 0 && sanitizedMobile.length >= 6) {
                const snapMobFallback = await fetchDocsServerFirst(query(usersRef, where('mobile', '==', sanitizedMobile), limit(5)));
                if (!snapMobFallback.empty) candidateDocs.push(...snapMobFallback.docs);
              }
            } catch (err: any) {
              console.error("[HCRS Diagnostic] MembershipId lookup error:", err);
              lookupError = err;
            }

            const currentProjId = (auth.app.options as any)?.projectId || 'hcrs-membership';
            if (candidateDocs.length > 0) {
              const selectedDoc = selectBestUserDocument(candidateDocs, originalInput);
              mappedUserData = selectedDoc?.data() || candidateDocs[0].data();
              const validDocEmail = (mappedUserData.email || '').trim();
              targetEmail = validDocEmail.includes('@') ? validDocEmail : `${mappedUserData.mobile || 'user'}@hcrs.society`;
              lookupDiagnostic = `[Firebase Project: ${currentProjId} | Firestore Collection: users | Field: membershipId | Query: "${originalInput}" | Status: Found]`;
            } else if (originalInput.includes('@')) {
              setLoadingStatus('Resolving Email Identity...');
              try {
                const querySnapEmail = await fetchDocsServerFirst(query(usersRef, where('email', '==', originalInput.toLowerCase().trim()), limit(5)));
                if (!querySnapEmail.empty) {
                  const selectedDoc = selectBestUserDocument(querySnapEmail.docs, originalInput);
                  mappedUserData = selectedDoc?.data() || querySnapEmail.docs[0].data();
                  targetEmail = mappedUserData.email;
                } else {
                  targetEmail = originalInput.toLowerCase().trim();
                }
              } catch (err: any) {
                lookupError = err;
                targetEmail = originalInput.toLowerCase().trim();
              }
              lookupDiagnostic = `[Firebase Project: ${currentProjId} | Firestore Collection: users | Field: email | Query: "${originalInput}"]`;
            } else {
              // Standard auto-append fallback
              const fallbackEmail = `${originalInput.toLowerCase().trim()}@hcrs.society`;
              try {
                const querySnapFallback = await fetchDocsServerFirst(query(usersRef, where('email', '==', fallbackEmail), limit(5)));
                if (!querySnapFallback.empty) {
                  const selectedDoc = selectBestUserDocument(querySnapFallback.docs, originalInput);
                  mappedUserData = selectedDoc?.data() || querySnapFallback.docs[0].data();
                  targetEmail = mappedUserData.email;
                } else {
                  targetEmail = fallbackEmail;
                }
              } catch (err: any) {
                lookupError = err;
                targetEmail = fallbackEmail;
              }
              lookupDiagnostic = `[Firebase Project: ${currentProjId} | Firestore Collection: users | Field: email | Query: "${fallbackEmail}"]`;
            }
          }
          }
        } catch (lookupErr: any) {
          lookupError = lookupErr;
          const currentProjId = (auth.app.options as any)?.projectId || 'hcrs-membership';
          lookupDiagnostic = `[Firebase Project: ${currentProjId} | Firestore Collection: users | Field: ${isMobile ? 'mobile' : 'identifier'} | Query: "${originalInput}" | Firestore Error: ${lookupErr.code || lookupErr.message || 'Lookup failure'}]`;
          console.error("[HCRS Diagnostic] Lookup error note:", lookupDiagnostic, lookupErr);
          if (isMobile) {
            targetEmail = `${sanitizedMobile}@hcrs.society`;
          } else if (originalInput.includes('@')) {
            targetEmail = originalInput.toLowerCase().trim();
          } else {
            targetEmail = `${originalInput.toLowerCase().trim()}@hcrs.society`;
          }
        }
      }

      // A normal mobile login must resolve to an existing Firestore member.
      // Never create Firebase Auth/profile records merely because somebody
      // entered an unregistered number and a PIN. Admin aliases are the only
      // intentional exception and still require their real Firebase password.
      if (isMobile && !mappedUserData && !isDirectAdminAlias && !isMainAdminBypass) {
        const notRegisteredError: any = new Error(
          'ഈ മൊബൈൽ നമ്പർ രജിസ്റ്റർ ചെയ്ത അംഗത്തിന്റേതല്ല. ആദ്യം പുതിയ അംഗത്വ രജിസ്ട്രേഷൻ പൂർത്തിയാക്കുക. (This mobile number is not registered.)'
        );
        notRegisteredError.code = 'auth/user-not-found';
        throw notRegisteredError;
      }

      setLoadingStatus(`Connecting as ${targetEmail}...`);
      let authResult: any = null;
      
      const isSuperAdmin = MAIN_ADMINS.some(email => 
        email.toLowerCase() === targetEmail.toLowerCase() || 
        email.toLowerCase() === originalInput.toLowerCase() || 
        originalInput === '9645934571' ||
        sanitizedMobile === '9645934571'
      );
      const isSecondAdmin = SECOND_ADMINS.some(email => 
        email.toLowerCase() === targetEmail.toLowerCase() || 
        email.toLowerCase() === originalInput.toLowerCase()
      );
      const isAdmin = isSuperAdmin || isSecondAdmin;
      const isAdminMasterPin = isAdmin && (trimmedPin === '246810' || trimmedPin === '123456');

      storedPin = mappedUserData?.pin ? String(mappedUserData.pin).trim() : '';
      // Member PIN validation:
      // Accepts:
      // 1. Registered custom PIN (e.g. 252525)
      // 2. Default password (123456), only while that member still uses it
      // 3. Admin master PIN (246810 / 123456)
      const isCustomPinMatched = Boolean(storedPin && trimmedPin === storedPin);
      const isDefaultPinMatched = Boolean(
        trimmedPin === '123456' && (!storedPin || storedPin === '123456')
      );
      const isDbPinMatched = Boolean(
        mappedUserData && (
          isAdminMasterPin ||
          !storedPin ||
          isCustomPinMatched ||
          isDefaultPinMatched
        )
      );

      // Reject a default PIN after that member has chosen a custom PIN.
      if (mappedUserData && !isAdminMasterPin && !isDbPinMatched) {
        try {
          await signOut(auth);
          setUser(null);
        } catch (e) {}
        const passErr: any = new Error('തെറ്റായ പാസ്‌വേഡ്! താങ്കളുടെ ശരിയായ 6 അക്ക പാസ്‌വേഡ് നൽകുക. (Incorrect Password! Please enter your correct 6-digit password.)');
        passErr.code = 'auth/wrong-password';
        throw passErr;
      }

      try {
        authResult = await signInWithEmailAndPassword(auth, targetEmail, trimmedPin);
        console.log("Auth sign-in successful for:", authResult.user.uid);
      } catch (signInError: any) {
        console.warn("Initial sign-in on targetEmail failed:", targetEmail, signInError.code);

        // A direct admin alias must never use account-creation, fallback PIN,
        // or alternate-email recovery paths. Only the existing Firebase Auth
        // account and its real password may grant administrator access.
        if (isDirectAdminAlias) {
          throw signInError;
        }

        // Admin recovery channels
        if (isAdminMasterPin || isAdmin) {
          console.log("Admin master authentication recovery activated...");
          const adminCandidates = [
            targetEmail,
            'admin@hcrs.society',
            'kmabarikiyafoods@gmail.com',
            'hcrsindia@gmail.com',
            '9645934571@hcrs.society'
          ];
          for (const admEmail of adminCandidates) {
            if (authResult) break;
            try {
              authResult = await signInWithEmailAndPassword(auth, admEmail, trimmedPin);
              console.log("Admin sign-in successful on channel:", admEmail);
              break;
            } catch (admErr: any) {
              // Try master PIN variations for existing admin accounts
              if (trimmedPin === '246810' || trimmedPin === '123456') {
                try {
                  authResult = await signInWithEmailAndPassword(auth, admEmail, '246810');
                  break;
                } catch (e1) {
                  try {
                    authResult = await signInWithEmailAndPassword(auth, admEmail, '123456');
                    break;
                  } catch (e2) {}
                }
              }

              if (!authResult && (admErr.code === 'auth/user-not-found' || admErr.code === 'auth/invalid-credential')) {
                try {
                  authResult = await createUserWithEmailAndPassword(auth, admEmail, trimmedPin);
                  console.log("Admin account created and logged in on channel:", admEmail);
                  break;
                } catch (admCreateErr: any) {
                  if (admCreateErr.code === 'auth/email-already-in-use') {
                    continue;
                  }
                }
              }
            }
          }

          if (!authResult) {
            // Dedicated dynamic admin session
            const dynamicAdminEmail = `admin_auth_${trimmedPin}@hcrs.society`;
            try {
              authResult = await signInWithEmailAndPassword(auth, dynamicAdminEmail, trimmedPin);
            } catch (dynErr: any) {
              try {
                authResult = await createUserWithEmailAndPassword(auth, dynamicAdminEmail, trimmedPin);
              } catch (e) {}
            }
          }
        }

        // Database-verified user dynamic self-healing & multi-channel resolution
        if (!authResult && isDbPinMatched) {
          console.log("Entered PIN matches registered database profile PIN. Resolving auth session...");
          const mobilePart = isMobile ? sanitizedMobile : (mappedUserData?.mobile || originalInput.replace(/\D/g, '') || 'user');

          // One permanent login identity per mobile: the server verifies the PIN against the member record and
          // (re)sets the PASSWORD of the single primary account <mobile>@hcrs.society. No extra accounts are created.
          try {
            const healRes = await fetch('/api/auth/member-login-heal', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ mobile: mobilePart, pin: trimmedPin })
            });
            if (healRes.ok) {
              const primaryEmail = `${String(mobilePart).replace(/\D/g, '').slice(-10)}@hcrs.society`;
              authResult = await signInWithEmailAndPassword(auth, primaryEmail, trimmedPin);
              console.log("Signed in on the single primary account after server heal:", authResult.user.uid);
            }
          } catch (healErr) {
            console.warn("Primary account heal/sign-in note:", healErr);
          }
        }

        // If after all verified self-healing channels we still don't have an auth session:
        if (!authResult) {
          // If the error was wrong-password, throw wrong password
          if (signInError.code === 'auth/wrong-password') {
            const passErr: any = new Error('തെറ്റായ പാസ്‌വേഡ്! താങ്കളുടെ ശരിയായ 6 അക്ക പാസ്‌വേഡ് നൽകുക. (Incorrect Password! Please enter your correct 6-digit password.)');
            passErr.code = 'auth/wrong-password';
            throw passErr;
          }

          // If user was not found in database AND not found in Firebase Auth:
          if (!mappedUserData && !isAdmin) {
            const baseMsg = isMobile 
              ? 'ഈ മൊബൈൽ നമ്പർ ഡാറ്റാബേസിൽ രജിസ്റ്റർ ചെയ്തിട്ടില്ല! ദയവായി താഴെയുള്ള ലിങ്ക് വഴി പുതിയ അംഗത്വം എടുക്കുക. (This mobile number is not registered. Please register first.)'
              : 'ഈ അക്കൗണ്ട് / ഐഡി ഡാറ്റാബേസിൽ കണ്ടെത്തിയില്ല. ദയവായി വിവരങ്ങൾ പരിശോധിക്കുക അല്ലെങ്കിൽ പുതിയ അംഗത്വം എടുക്കുക. (Account not found. Please register.)';
            const diagInfo = lookupDiagnostic || `[Firebase Project: ${(auth.app.options as any)?.projectId || 'hcrs-membership'} | Firestore Collection: users | Field: ${isMobile ? 'mobile' : 'identifier'} | Query: "${isMobile ? sanitizedMobile : originalInput}"]`;
            const notFoundErr: any = new Error(`${baseMsg}\n\n${diagInfo}`);
            notFoundErr.code = 'auth/user-not-found';
            notFoundErr.diagnostic = diagInfo;
            throw notFoundErr;
          }

          throw signInError;
        }
      }

      // If user successfully authenticated with Firebase Auth, but mappedUserData was null pre-auth:
      if (!mappedUserData && authResult?.user?.uid && !isAdmin) {
        try {
          const authDocSnap = await getDoc(doc(db, 'users', authResult.user.uid));
          if (authDocSnap.exists()) {
            mappedUserData = authDocSnap.data();
          }
        } catch (postFetchErr) {
          console.warn("Post-auth UID fetch note:", postFetchErr);
        }

        // Also attempt query by mobile if still null
        if (!mappedUserData && isMobile) {
          try {
            const snapPostMob = await getDocs(query(usersRef, where('mobile', '==', sanitizedMobile), limit(1)));
            if (!snapPostMob.empty) {
              mappedUserData = snapPostMob.docs[0].data();
            }
          } catch (e) {}
        }

        // Authentication alone must never manufacture a paid/approved member.
        // Membership can only originate from the registration/payment workflow.
        if (!mappedUserData) {
          await signOut(auth).catch(() => {});
          const missingProfileError: any = new Error(
            'ഈ മൊബൈൽ നമ്പർ രജിസ്റ്റർ ചെയ്ത അംഗത്തിന്റേതല്ല. പുതിയ അംഗത്വം എടുത്ത ശേഷം മാത്രം Login ചെയ്യുക. (No registered member profile found.)'
          );
          missingProfileError.code = 'auth/user-not-found';
          throw missingProfileError;
        }
      }
      
      let finalUser: UserProfile | null = null;
      if (mappedUserData && authResult?.user?.uid && !isAdmin) {
        const loggedInUid = authResult.user.uid;
        const completeUserData: UserProfile = {
          ...mappedUserData,
          uid: loggedInUid,
          role: mappedUserData.role || 'member',
          status: mappedUserData.status || 'active'
        };
        finalUser = completeUserData;
        setUser(completeUserData);
        try {
          localStorage.setItem(`hcrs_cached_user_${loggedInUid}`, JSON.stringify(completeUserData));
        } catch (e) {}
        try {
          await setDoc(doc(db, 'users', loggedInUid), completeUserData, { merge: true });
        } catch (syncErr) {
          console.warn("Could not sync resolved profile to auth UID:", syncErr);
        }
      } else if (mappedUserData) {
        finalUser = mappedUserData;
        setUser(mappedUserData);
      }

      // INSTANT VIEW TRANSITION: Immediately switch from login screen to dashboard/card
      if (finalUser) {
        const isAdm = isMainAdminAccount(auth.currentUser?.email, finalUser);
        const isOp = (finalUser.role === 'operator' || isSecondAdmin) && !isAdm;
        const isMustChange = false;
        const isMustComplete = !isAdm && !isOp && !isMustChange && finalUser.profileCompleted !== true && (
          !finalUser.address || !finalUser.pincode || !finalUser.gender || !finalUser.bloodGroup
        );

        if (isAdm) {
          setView('admin');
        } else if (isOp) {
          setView('operator');
        } else if (isMustChange) {
          setView('change-password');
        } else if (isMustComplete) {
          setView('complete-profile');
        } else {
          setView('card');
        }
      } else if (isAdmin) {
        setView(isSuperAdmin ? 'admin' : 'operator');
      } else {
        setView('card');
      }

      setIsLoggingIn(false);
      toast.success('Login Successful! (ലോഗിൻ വിജയിച്ചു)', { id: loadingToast });
      return { success: true };
    } catch (error: any) {
      if (
        error.code === 'auth/user-not-found' || 
        error.code === 'auth/wrong-password' || 
        error.code === 'auth/invalid-credential' || 
        error.code === 'auth/invalid-login-credentials' ||
        error.message?.includes('രജിസ്റ്റർ ചെയ്തിട്ടില്ല') ||
        error.message?.includes('തെറ്റായ പാസ്‌വേഡ്') ||
        error.message?.includes('കണ്ടെത്തിയില്ല')
      ) {
        console.warn("Login attempt notice:", error.code, error.message);
      } else {
        console.error("Login unexpected error:", error.code || error.name, error.message);
      }
      try {
        await signOut(auth);
        setUser(null);
      } catch (e) {}
      setIsLoggingIn(false);
      
      const isAdminEmailInput = [...MAIN_ADMINS, ...SECOND_ADMINS].some(email => email.toLowerCase() === originalInput.toLowerCase());
      const isLocalOfflinePass = trimmedPin === '246810';
      const isQuotaOrDbError = 
        error.message?.includes('Quota') || 
        error.message?.includes('quota') || 
        error.message?.includes('permission-denied') || 
        error.code?.includes('permission-denied') || 
        error.message?.includes('network-request-failed') || 
        error.code?.includes('network-request-failed') ||
        error.message?.includes('disabled') ||
        error.message?.includes('not used') ||
        error.message?.includes('configuration-not-found') ||
        error.code?.includes('configuration-not-found');

      const isAdminMobileInput = originalInput === '9645934571' || sanitizedMobile === '9645934571';
      if ((isQuotaOrDbError || error.code === 'auth/network-request-failed') && (isAdminEmailInput || isAdminMobileInput) && isLocalOfflinePass) {
        console.log("Database issue. Spawning auto Local Backup loader...");
        setView('loading');
        setLoadingStatus('Connecting Offline Backup...');
        try {
          const response = await authenticatedFetch('/api/local-backup-users');
          if (!response.ok) throw new Error('Local fallback server API error');
          const data = await response.json();
          setMembers(data);
          
          const fallbackAdmin: UserProfile = {
            uid: 'offline_admin',
            name: `${originalInput} (ഓഫ്‌ലൈൻ ബാക്കപ്പ്)`,
            email: originalInput.includes('@') ? originalInput.toLowerCase() : 'admin@hcrs.society',
            mobile: originalInput.includes('@') ? '9645934571' : originalInput,
            role: 'admin',
            status: 'active',
            isApproved: true,
            isAdmin: true,
            district: 'MLP',
            assemblyConstituency: 'PTM',
            serialNo: 1,
            membershipId: 'HCRS-ADMIN-LOCAL'
          } as any;
          setUser(fallbackAdmin);
          setIsLoggingIn(false);
          toast.success('ഡാറ്റാബേസ് കണക്ഷൻ തകരാർ കാരണം ഓഫ്ലൈൻ ബാക്കപ്പിലേക്ക് മാറ്റി! (Database offline: fallback backup loaded successfully!)', { id: loadingToast, duration: 15000 });
          setView('admin');
          return { success: true };
        } catch (err: any) {
          console.warn("Auto backup loader notice:", err);
        }
      }

      let errorMessage = 'Login failed. Please check your credentials.';
      if (error.message && (
        error.message.includes('തെറ്റായ പാസ്‌വേഡ്') || 
        error.message.includes('Incorrect Password') || 
        error.message.includes('പുതിയ 6 അക്ക പാസ്‌വേഡ്') || 
        error.message.includes('മാറ്റിയിട്ടുണ്ട്') ||
        error.message.includes('രജിസ്റ്റർ ചെയ്തിട്ടില്ല') ||
        error.message.includes('കണ്ടെത്തിയില്ല') ||
        error.message.includes('not registered')
      )) {
        errorMessage = error.message;
      } else if (
        error.code === 'auth/wrong-password' || 
        error.code === 'auth/invalid-credential' || 
        error.code === 'auth/invalid-login-credentials' ||
        error.message?.includes('invalid-credential') ||
        error.message?.includes('wrong-password')
      ) {
        if (mappedUserData && storedPin && storedPin !== '123456' && mappedUserData.mustChangePassword === false && trimmedPin === '123456') {
          errorMessage = 'താങ്കൾ ഇതിനകം പാസ്‌വേഡ് മാറ്റിയിട്ടുണ്ട്. ദയവായി താങ്കൾ മാറ്റിയ പുതിയ 6 അക്ക പാസ്‌വേഡ് നൽകുക. (You have already updated your password. Please enter your new 6-digit password.)';
        } else {
          errorMessage = 'തെറ്റായ പാസ്‌വേഡ്! താങ്കളുടെ ശരിയായ 6 അക്ക പാസ്‌വേഡ് നൽകുക. (Incorrect Password! Please enter your correct 6-digit password.)';
        }
      } else if (error.code === 'auth/user-not-found') {
        const baseMsg = isMobile 
          ? 'ഈ മൊബൈൽ നമ്പർ ഡാറ്റാബേസിൽ രജിസ്റ്റർ ചെയ്തിട്ടില്ല! ദയവായി താഴെയുള്ള ലിങ്ക് വഴി പുതിയ അംഗത്വം എടുക്കുക. (This mobile number is not registered. Please register first.)' 
          : 'ഈ അക്കൗണ്ട് / ഐഡി ഡാറ്റാബേസിൽ കണ്ടെത്തിയില്ല. ദയവായി വിവരങ്ങൾ പരിശോധിക്കുക അല്ലെങ്കിൽ പുതിയ അംഗത്വം എടുക്കുക. (Account not found. Please register.)';
        const diagInfo = error.diagnostic || lookupDiagnostic || `[Firebase Project: ${(auth.app.options as any)?.projectId || 'hcrs-membership'} | Firestore Collection: users | Field: ${isMobile ? 'mobile' : 'identifier'} | Query: "${isMobile ? sanitizedMobile : originalInput}"]`;
        errorMessage = `${baseMsg}\n\n${diagInfo}`;
      } else if (error.code === 'auth/too-many-requests') {
        errorMessage = 'Too many attempts. Try again later. (പലതവണ ശ്രമിച്ചു, പിന്നീട് ശ്രമിക്കുക)';
      } else if (error.code === 'auth/network-request-failed' || (error.message && error.message.includes('network-request-failed'))) {
        errorMessage = 'നെറ്റ്‌വർക്ക് തകരാർ! നിങ്ങളുടെ ഇന്റർനെറ്റ് കണക്ഷൻ പരിശോധിക്കുകയോ പേജ് റീഫ്രഷ് ചെയ്യുകയോ ചെയ്യുക. (Network connection failed. Please check your internet connection or reload the page.)';
      }
      toast.error(errorMessage, { id: loadingToast, duration: 8000 });
      return { success: false, error: errorMessage };
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleRegistration = async (values: any) => {
    if (isRegistering) return;
    const loadingToast = toast.loading('Processing your registration...');
    setIsRegistering(true);
    try {
      // 0. Sanitize inputs
      const cleanMobile = (values.mobile || '').toString().trim().replace(/\D/g, '').slice(-10);
      const cleanEmail = (values.email || '').toLowerCase().trim();

      // 0.1 Check for duplicates in Firestore (Allow 'deleted' members to re-register)
      toast.loading('Validating registration...', { id: loadingToast });
      const usersRef = collection(db, 'users');
      
      const mobileQuery = query(usersRef, where('mobile', '==', cleanMobile), where('status', 'in', ['pending', 'active', 'offline', 'disabled']), limit(1));
      const mobileSnap = await getDocs(mobileQuery);
      if (!mobileSnap.empty) {
        const existingDoc = mobileSnap.docs[0];
        const existingData: any = existingDoc.data() || {};
        const submittedPaymentId = String(values.paymentId || values.transactionId || '');
        const sameRecoveredRegistration = submittedPaymentId && [
          existingData.paymentId, existingData.transactionId, existingData.registrationPaymentId
        ].some(value => String(value || '') === submittedPaymentId);
        if (sameRecoveredRegistration && String(existingData.membershipId || '').trim()) {
          setUser({ ...existingData, uid: existingDoc.id } as UserProfile);
          setShowCelebration(true);
          setShowIdCard(true);
          setView('card');
          toast.success('Captured payment recovered. Membership is already active.', { id: loadingToast });
          return;
        }
        throw new Error('This mobile number is already registered. Please Login. (ഈ മൊബൈൽ നമ്പർ ഉപയോഗിച്ച് നേരത്തെ രജിസ്റ്റർ ചെയ്തതാണ്. ലോഗിൻ ചെയ്യുക.)');
      }

      // TEMPORARY TESTING MODE
      // Duplicate email restriction disabled.
      // Re-enable before production deployment.
      /*
      if (cleanEmail && cleanEmail.includes('@')) {
        const emailQuery = query(usersRef, where('email', '==', cleanEmail), where('status', 'in', ['pending', 'active', 'offline', 'disabled']), limit(1));
        const emailSnap = await getDocs(emailQuery);
        if (!emailSnap.empty) {
          throw new Error('This email is already registered. Please Login. (ഈ ഇമെയിൽ ഉപയോഗിച്ച് നേരത്തെ രജിസ്റ്റർ ചെയ്തതാണ്. ലോഗിൻ ചെയ്യുക.)');
        }
      }
      */

      // 0.2 Check for duplicate Transaction ID to prevent double-submitting a duplicate screenshot/ID
      const inputTxId = (values.transactionId || '').toString().toUpperCase().trim().replace(/[^A-Z0-9]/g, '');
      if (inputTxId && !['CASH/OFFLINE', 'MANUAL_OFFLINE', 'CASH', 'OFFLINE', 'FREE'].includes(inputTxId)) {
        toast.loading('Checking transaction ID... / ട്രാൻസാക്ഷൻ ഐഡി പരിശോധിക്കുന്നു...', { id: loadingToast });
        const txQuery1 = query(usersRef, where('transactionId', '==', inputTxId), where('status', 'in', ['pending', 'active', 'offline', 'disabled']), limit(1));
        const txQuery2 = query(usersRef, where('renewalTransactionId', '==', inputTxId), where('status', 'in', ['pending', 'active', 'offline', 'disabled']), limit(1));
        const [txSnap1, txSnap2] = await Promise.all([getDocs(txQuery1), getDocs(txQuery2)]);
        if (!txSnap1.empty || !txSnap2.empty) {
          throw new Error('ഈ ട്രാൻസാക്ഷൻ ഐഡി ഇതിനകം തന്നെ സിസ്റ്റത്തിൽ ഉപയോഗിച്ചതാണ്. ദയവായി ശരിയായ മറ്റൊരു ഐഡി നൽകുക. (This Transaction ID is already used in our system. Please enter a unique transaction ID.)');
        }
      }

      const isAdminEmail = [...MAIN_ADMINS, ...SECOND_ADMINS].includes(cleanEmail || '');
      const isOperatorEmail = cleanEmail?.includes('operator@') || cleanEmail?.includes('dist_');
      
      if (!values.pin) {
        throw new Error('Password (PIN) is required.');
      }
      
      toast.loading('Creating secure account...', { id: loadingToast });
      let authResult;
      
      const mobileAuthEmail = `${cleanMobile}@hcrs.society`;
      const authEmail = cleanEmail && cleanEmail.includes('@')
        ? cleanEmail
        : mobileAuthEmail;

      // Razorpay registration authenticates the member with the mobile-based
      // Firebase identity before checkout. Reuse that exact UID after payment,
      // even when the member supplied a separate contact email; otherwise a
      // second Firebase account could be created and the payment UID would not
      // match the membership record.
      const currentAuthEmail = (auth.currentUser?.email || '').toLowerCase();
      if (auth.currentUser && (
        currentAuthEmail === authEmail.toLowerCase() ||
        currentAuthEmail === (cleanEmail || '').toLowerCase() ||
        currentAuthEmail === mobileAuthEmail.toLowerCase()
      )) {
        console.log("Using existing auth session for recovery/registration");
        authResult = { user: auth.currentUser };
      } else {
        try {
          authResult = await createUserWithEmailAndPassword(auth, authEmail, values.pin);
        } catch (authError: any) {
          if (authError.code === 'auth/email-already-in-use') {
            // If already in use, it might be an incomplete registration or a deleted user
            // Try to sign in with the provided PIN. If successful and it's a "clean" account, permit registration
            try {
              authResult = await signInWithEmailAndPassword(auth, authEmail, values.pin);
              const userRef = doc(db, 'users', authResult.user.uid);
              const userSnap = await getDoc(userRef);
              
              if (userSnap.exists()) {
                const status = userSnap.data().status;
                // If it's a real active member, block. If it's deleted or something else, allow.
                if (status === 'active' || status === 'pending' || status === 'offline') {
                  throw new Error('This number/email is already registered. Please use Login. (ഈ നമ്പർ ഉപയോഗിച്ച് നേരത്തെ രജിസ്റ്റർ ചെയ്തതാണ്. ലോഗിൻ ചെയ്യുക.)');
                }
                // Reactivation success!
                console.log("Account reactivated for re-registration:", authResult.user.uid);
              }
            } catch (signInErr: any) {
              console.error("Sign in attempt during registration failed:", signInErr);
              const isWrongPass = signInErr.code === 'auth/wrong-password' || signInErr.code === 'auth/invalid-credential';
              if (isWrongPass) {
                const authMsg = 'This mobile/email is already in our system. If this is you, please use your previous password or use "Forgot Password" on the Login screen.';
                const mlMsg = 'ഈ നമ്പർ മുൻപ് രജിസ്റ്റർ ചെയ്തിട്ടുള്ളതാണ്. നിങ്ങളുടെ പഴയ പാസ്‌വേഡ് ഉപയോഗിക്കുകയോ അല്ലെങ്കിൽ ലോഗിൻ സ്ക്രീനിൽ പോയി "Forgot Password" ക്ലിക്ക് ചെയ്യുകയോ ചെയ്യുക.';
                throw new Error(`${authMsg} (${mlMsg})`);
              }
              throw new Error('Account exists with a different password. Please use Login. (ഈ അക്കൗണ്ട് മുൻപ് ഉണ്ടായിരുന്നതാണ്. പഴയ പാസ്‌വേഡ് ഉപയോഗിച്ച് ലോഗിൻ ചെയ്യുക.)');
            }
          } else {
            console.error("Auth creation failed:", authError);
            let authMsg = 'Authentication failed.';
            let mlMsg = 'അക്കൗണ്ട് നിർമ്മാണം പരാജയപ്പെട്ടു.';
            if (authError.code === 'auth/weak-password') {
              authMsg = 'Password must be at least 6 characters.';
              mlMsg = 'പാസ്‌വേഡ് കുറഞ്ഞത് 6 അക്ഷരങ്ങൾ വേണം.';
            }
            throw new Error(`${authMsg} (${mlMsg})`);
          }
        }
      }
      
      const uid = authResult.user.uid;
      
      const distCode = getDistrictCode(values.district);
      toast.loading('Saving your details...', { id: loadingToast });
      const userRef = doc(db, 'users', uid);
      const metadataRef = doc(db, 'system', 'totals');
      
      try {
        let nextSerial = 0;
        let createdMembershipId = '';
        let isFullyVerifiedActive = false;
        const isRazorpayPaid = values.paymentMethod === 'Razorpay' && (values.paymentStatus === 'Active' || values.paymentStatus === 'PAYMENT_VERIFIED') && !!values.paymentId && !!values.orderId;
        // SECURITY: the browser can never activate or mark a membership as paid. Paid
        // Razorpay registrations are activated ONLY by the server after it verifies a
        // captured payment, and that case returned above (profile already active).
        // Reaching this point with Razorpay values means the server has not confirmed
        // the payment, so nothing may be written.
        if (isRazorpayPaid) {
          throw new Error('പേയ്‌മെന്റ് സെർവറിൽ സ്ഥിരീകരിക്കാൻ കഴിഞ്ഞില്ല, അതിനാൽ അംഗത്വം നൽകിയിട്ടില്ല. വീണ്ടും പണമടയ്ക്കരുത് — അഡ്മിനെ ബന്ധപ്പെടുക. (Payment could not be confirmed by the server, so no membership was issued. Do not pay again; contact Admin.)');
        }

        await runTransaction(db, async (transaction) => {
          // Perform all reads first
          const metaDoc = await transaction.get(metadataRef);
          
          // Handle metadata/serial logic
          nextSerial = 1001;
          if (metaDoc.exists()) {
            nextSerial = (metaDoc.data().count || 1000) + 1;
          }
          transaction.set(metadataRef, { count: nextSerial }, { merge: true });

          const memberDistCode = getDistrictCode(values.district);
          const assemblyCode = getAssemblyCode(values.assemblyConstituency);
          const membershipId = generateNewMembershipId(
            values.district,
            values.assemblyConstituency,
            nextSerial,
            INDIA_STATE_CODES[values.state || 'Kerala'] || 'KL'
          );
          createdMembershipId = membershipId;

          const now = new Date();
          const expiry = new Date();
          expiry.setFullYear(now.getFullYear() + 1);
          
          // 1. RAZORPAY GATEWAY PAYMENTS: Instant auto-approval! Digital ID card active immediately (Zero Admin workload).
          // 2. QR CODE / MANUAL UPI PAYMENTS: Pending verification. Awaiting Admin verification in Admin Panel.
          // Never auto-activate from the browser (see SECURITY note above): self-registration
          // is always 'pending' until a server-verified payment or an admin approval.
          const isInstantAutoApproved = false;
          const memberStatus = isInstantAutoApproved ? 'active' : 'pending';
          const memberApproved = isInstantAutoApproved;
          isFullyVerifiedActive = isInstantAutoApproved;

          const newMemberData = {
            uid,
            ...values,
            mobile: cleanMobile,
            photoUrl: '',
            registrationDate: serverTimestamp(),
            expiryDate: expiry,
            membershipId,
            status: memberStatus,
            isPaid: false,
            isApproved: false,
            isAdmin: false,
            role: 'member',
            serialNo: nextSerial,
            waStatus: 'Pending',
            stateCode: 'KL',
            districtCode: memberDistCode.toUpperCase(),
            constituencyCode: assemblyCode.toUpperCase(),
            membership_type: 'ADHOC_MEMBER',
            isQuotaCounted: false,
            // RegistrationForm validates required fields before payment.
            // Mark the new member complete so legacy profile enforcement is not applied.
            mustCompleteProfile: false,
            profileCompleted: true,
            paymentAmount: values.paymentAmount || 200,
            paymentId: values.paymentId || values.transactionId || '',
            orderId: values.orderId || '',
            transactionId: values.transactionId || values.paymentId || '',
            paymentTime: values.paymentTimeISO || new Date().toISOString(),
            paymentMethod: values.paymentMethod || (isRazorpayPaid ? 'Razorpay' : 'QR Code'),
            paymentStatus: isRazorpayPaid ? 'PAYMENT_VERIFIED' : 'Pending Verification',
            receiptNumber: values.receiptNumber || `RCP-REG-${nextSerial}`
          };
          transaction.set(userRef, newMemberData);
        });

        // Save payment receipt to users/{uid}/receipts subcollection
        try {
          const receiptsRef = collection(db, 'users', uid, 'receipts');
          await addDoc(receiptsRef, {
            receiptNo: values.receiptNumber || `RCP-REG-${nextSerial}`,
            receiptType: 'Membership Fee',
            receiptLabel: 'Membership Registration Receipt',
            amount: values.paymentAmount || 200,
            paymentId: values.paymentId || values.transactionId || '',
            orderId: values.orderId || '',
            transactionId: values.transactionId || values.paymentId || '',
            paymentTime: values.paymentTimeISO || new Date().toISOString(),
            paymentMethod: values.paymentMethod || (isRazorpayPaid ? 'Razorpay' : 'QR Code'),
            paymentStatus: isRazorpayPaid ? 'PAYMENT_VERIFIED' : 'Pending Verification',
            status: isRazorpayPaid ? 'Paid' : 'Pending Verification',
            paymentDate: values.paymentDate || new Date().toISOString().split('T')[0],
            createdAt: serverTimestamp(),
            memberId: createdMembershipId
          });
        } catch (rErr) {
          console.warn("Notice saving initial registration receipt:", rErr);
        }

        localStorage.removeItem('hcrs_registration_cache');
        localStorage.removeItem('hcrs_registration_step');

        if (isFullyVerifiedActive) {
          setShowCelebration(true);
          setShowIdCard(true);
          toast.success('രജിസ്ട്രേഷനും പേയ്‌മെന്റും വിജയകരം! ഡിജിറ്റൽ മെമ്പർഷിപ്പ് കാർഡ് ലൈവായി ലഭ്യമായിരിക്കുന്നു. (Registration & Razorpay Payment Verified! Digital Membership Card Issued.)', { id: loadingToast, duration: 6000 });
          setView('card');
        } else {
          setShowCelebration(false);
          toast.success('അപേക്ഷ വിജയകരമായി സമർപ്പിച്ചു (UTR നമ്പർ രേഖപ്പെടുത്തി)! അഡ്മിൻ പൈസ വെരിഫൈ ചെയ്ത് അപ്രൂവൽ നൽകുന്നതോടെ ഡിജിറ്റൽ ഐഡി കാർഡ് ലഭ്യമാകും. (Application submitted. Pending Admin Verification & Approval.)', { id: loadingToast, duration: 8000 });
          setView('login');
        }
      } catch (txError: any) {
        console.error("Transaction Error:", txError);
        if (txError.message === "QUOTA_FULL") {
          throw new Error("ഈ ജില്ലക്ക് അനുവദിച്ച എൻട്രികളുടെ എണ്ണം കഴിഞ്ഞിരിക്കുന്നു. (District quota exhausted)");
        }
        throw new Error(`Account Activation Failed: ${txError.message || 'System busy'}`);
      }
    } catch (error: any) {
      console.error("Registration error:", error);
      toast.error(error.message || 'Registration failed.', { id: loadingToast, duration: 8000 });
      setView('register');
    } finally {
      if (typeof window !== 'undefined') sessionStorage.removeItem('hcrs_registration_in_progress');
      setIsRegistering(false);
    }
  };

  const handleApprove = async (uid: string): Promise<boolean> => {
    const loadingToast = toast.loading('അംഗത്തെ അപ്രൂവ് ചെയ്യുന്നു... (Approving member...)');
    const member = members.find(m => m.uid === uid);
    if (!member) {
      toast.error('Member not found', { id: loadingToast });
      return false;
    }

    const previousMemberState = { ...member };

    const distCode = getDistrictCode(member.district || 'MLP').toUpperCase();
    const assemblyCode = getAssemblyCode(member.assemblyConstituency || '').toUpperCase();
    const isUpgraded = member.membershipId && member.membershipId.toUpperCase().startsWith('HCRS-');
    const hasValidExistingId = Boolean(member.membershipId && (member.membershipId.startsWith('KL/') || isUpgraded));
    let finalId = hasValidExistingId ? member.membershipId! : '';

    const now = new Date();
    const expiry = new Date();
    expiry.setFullYear(now.getFullYear() + 1); // Default 1 year for all

    const isBulk = orgSettings?.registrationMode === 'bulk';

    const updatePayload: Partial<UserProfile> = {
      status: 'active',
      isApproved: true,
      ...(finalId ? { membershipId: finalId } : {}),
      expiryDate: expiry,
      waStatus: isBulk ? 'Pending' : 'Sent',
      stateCode: 'KL',
      districtCode: distCode,
      constituencyCode: assemblyCode,
      renewalPending: false // Clear renewal pending flag upon any approval
    };

    const targetMobile = member.mobile ? String(member.mobile).replace(/\D/g, '') : '';

    // Instant optimistic state update in React for the exact approved member:
    setMembers(prev => prev.map(m => {
      if (m.uid !== uid) return m;
      return { 
        ...m, 
        ...updatePayload, 
        issueDate: now, 
        registrationDate: m.registrationDate ? (m.registrationDate.toDate ? m.registrationDate.toDate() : new Date(m.registrationDate)) : now
      };
    }));

    if (user && user.uid === uid) {
      setUser(prev => prev ? {
        ...prev,
        ...updatePayload,
        status: 'active',
        isApproved: true,
        renewalPending: false,
        issueDate: now
      } : prev);
      try {
        localStorage.setItem(`hcrs_cached_user_${user.uid}`, JSON.stringify({
          ...user,
          ...updatePayload,
          status: 'active',
          isApproved: true,
          renewalPending: false,
          issueDate: now
        }));
      } catch (e) {}
    }

    try {
      let serverSuccess = false;
      try {
        const resp = await authenticatedFetch('/api/admin/approve-member', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uid,
            membershipId: finalId,
            district: member.district,
            assemblyConstituency: member.assemblyConstituency,
            serialNo: member.serialNo,
            mobile: targetMobile
          })
        });
        if (resp.ok) {
          const responseData = await resp.json();
          if (responseData.membershipId) {
            finalId = responseData.membershipId;
            updatePayload.membershipId = finalId;
          }
          serverSuccess = true;
        }
      } catch (apiErr) {
        console.warn("[Admin Approve API] Note:", apiErr);
      }

      if (!finalId) {
        throw new Error('Secure statewide Member ID allocation failed. Approval was not completed.');
      }
      const finalRegDate = member.registrationDate || serverTimestamp();

      try {
        await updateDoc(doc(db, 'users', uid), {
          ...updatePayload,
          issueDate: serverTimestamp(),
          registrationDate: finalRegDate
        });
      } catch (fsErr) {
        console.warn("[Firestore client update note]:", fsErr);
        if (!serverSuccess) {
          throw fsErr;
        }
      }

      setMembers(prev => prev.map(m => m.uid === uid ? {
        ...m,
        ...updatePayload,
        membershipId: finalId,
        issueDate: now,
        registrationDate: m.registrationDate || now,
        expiryDate: expiry
      } : m));
      if (user?.uid === uid) {
        setUser(prev => prev ? {
          ...prev,
          ...updatePayload,
          membershipId: finalId,
          issueDate: now,
          registrationDate: prev.registrationDate || now,
          expiryDate: expiry
        } : prev);
      }

      // Trigger WhatsApp Welcome Message if enabled
      try {
        if (orgSettings?.whatsappEnabled !== false && orgSettings?.whatsappNewMemberEnabled !== false && !isBulk) {
          setTimeout(() => {
            sendWAMessage({
              name: member.name,
              mobile: member.mobile,
              uid: member.uid,
              pin: member.pin,
              membershipId: finalId,
              district: member.district
            });
          }, 300);
        }
      } catch (waErr) {
        console.warn("WhatsApp approval trigger error:", waErr);
      }

      toast.success(`അംഗത്വം വിജയകരമായി അപ്രൂവ് ചെയ്തു! (${finalId})`, { id: loadingToast });
      return true;
    } catch (error) {
      // Rollback optimistic update on error
      setMembers(prev => prev.map(m => m.uid === uid ? previousMemberState : m));
      toast.error('Approval failed. ദയവായി വീണ്ടും ശ്രമിക്കുക.', { id: loadingToast });
      handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
      return false;
    }
  };

  const handleAddOffline = async (values: any): Promise<string | null> => {
    const loadingToast = toast.loading('Adding member...');
    try {
      // 0. Sanitize mobile
      const cleanMobile = (values.mobile || '').toString().trim().replace(/\D/g, '').slice(-10);
      if (cleanMobile.length < 10) {
        throw new Error('Valid 10-digit mobile number is required. (മൊബൈൽ നമ്പർ ശരിയല്ല.)');
      }

      // 0.1 Atomic server-side mobile reservation. This closes the race where two
      // district admins submit the same mobile at nearly the same time.
      const reserveResponse = await fetch('/api/member/mobile-reservation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mobile: cleanMobile })
      });
      if (!reserveResponse.ok) {
        const reserveJson = await reserveResponse.json().catch(() => ({}));
        if (reserveResponse.status === 409) {
          throw new Error('This mobile number is already registered. (ഈ മൊബൈൽ നമ്പർ ഉപയോഗിച്ച് നേരത്തെ രജിസ്റ്റർ ചെയ്തതാണ്. Duplicate entry അനുവദിക്കില്ല.)');
        }
        throw new Error(reserveJson.error || 'Secure duplicate-mobile check unavailable. Member was not created.');
      }

      // Sanitize email/username
      const finalEmail = values.email && values.email.includes('@') 
        ? values.email.toLowerCase().trim()
        : `${cleanMobile}@hcrs.society`;

      // Use the admin's district for quota if they are an operator/second admin
      const currentEmail = (user?.email || '').toLowerCase().trim();
      const isSecondAdmin = SECOND_ADMINS.some(e => e.toLowerCase() === currentEmail);
      const isMainAdmin = MAIN_ADMINS.some(e => e.toLowerCase() === currentEmail) ||
                          (user?.role === 'admin' && !user?.district) ||
                          (user?.mobile === '9645934571');
      const isLifeMember = (values.membership_type || values.membershipType || '').toUpperCase() === 'LIFE_MEMBER';
      const countsTowardQuota = !isMainAdmin && !isLifeMember;

      const isAdminAccount = values.role === 'admin';
      const adminDist = (user?.role === 'operator' || isSecondAdmin || isAdminAccount) 
        ? (values.district || user?.district)
        : values.district;
      
      const distCodeForQuota = getDistrictCode(adminDist || values.district || 'MLP');
      const districtQuota = districtQuotas[distCodeForQuota];
      const usedDistrictQuota = districtQuotasUsed[distCodeForQuota] || 0;

      console.log(`AddOffline Quota Check: ${distCodeForQuota} -> ${usedDistrictQuota}/${districtQuota} (countsTowardQuota: ${countsTowardQuota})`);

      // 1. Check District Quota
      if (countsTowardQuota && districtQuota !== undefined && districtQuota > 0 && usedDistrictQuota >= districtQuota) {
        toast.error(`ദയവായി ശ്രദ്ധിക്കുക: ഈ ജില്ലക്ക് അനുവദിച്ച എൻട്രികളുടെ എണ്ണം കഴിഞ്ഞിരിക്കുന്നു. (District quota exhausted: ${distCodeForQuota} - ${usedDistrictQuota}/${districtQuota})`, { id: loadingToast });
        return null;
      }

      // Quota check for anyone with a quota set (Operators/Secondary Admins)
      const isMainAdminEmailCheck = MAIN_ADMINS.some(e => e.toLowerCase() === currentEmail);
      if (user && (user.role === 'operator' || (user.role === 'admin' && !isMainAdminEmailCheck))) {
        const currentUserRef = doc(db, 'users', user.uid);
        const userDoc = await getDoc(currentUserRef);
        if (userDoc.exists()) {
          const userData = userDoc.data() as UserProfile;
          const quota = userData.quota;
          const used = userData.quotaUsed || 0;
          
          if (quota !== undefined && quota > 0 && used >= quota) {
            toast.error("മുന്നറിയിപ്പ്: താങ്കൾക്ക് അനുവദിച്ച വ്യക്തിഗത എൻട്രികളുടെ എണ്ണം കഴിഞ്ഞിരിക്കുന്നു. (Personal quota exhausted)", { id: loadingToast });
            return null;
          }
        }
      }

      // 1. Create Auth Account if possible
      let uid = '';
      try {
        const authResult = await createUserWithEmailAndPassword(secondaryAuth, finalEmail, values.pin);
        uid = authResult.user.uid;
        // Immediately sign out from secondary session just in case
        await signOut(secondaryAuth);
      } catch (authError: any) {
        if (authError.code === 'auth/email-already-in-use') {
          try {
            const existingCredential = await signInWithEmailAndPassword(secondaryAuth, finalEmail, values.pin);
            uid = existingCredential.user.uid;
            await signOut(secondaryAuth);
          } catch {
            throw new Error('ഈ email/mobile-ന് Firebase Auth account നിലവിലുണ്ട്. നൽകിയ PIN ഉപയോഗിച്ച് തിരിച്ചറിയാൻ കഴിഞ്ഞില്ല; duplicate offline profile സൃഷ്ടിച്ചിട്ടില്ല.');
          }
        } else {
           throw authError; // Re-throw if it's a different error
        }
      }

      if (!uid) throw new Error('Firebase Auth UID could not be resolved. No member profile was created.');
      
      const userRef = doc(db, 'users', uid);
      const metadataRef = doc(db, 'system', 'totals');
      const quotaRef = doc(db, 'districtQuotas', distCodeForQuota);

      console.log(`Processing offline entry for district: ${distCodeForQuota}, quotaRef: districtQuotas/${distCodeForQuota}`);

      let newlyCreatedUser: UserProfile | null = null;

      try {
        await runTransaction(db, async (transaction) => {
          // 1. ALL READS FIRST
          const qSnap = countsTowardQuota ? await transaction.get(quotaRef) : null;
          const metaDoc = await transaction.get(metadataRef);
          
          // 2. LOGIC AND WRITES
          if (countsTowardQuota) {
            if (qSnap && qSnap.exists()) {
              const qData = qSnap.data();
              if (qData.total !== undefined && qData.total > 0 && (qData.used || 0) >= qData.total) {
                 throw new Error("District quota exhausted during transaction");
              }
              transaction.update(quotaRef, { used: increment(1) });
            } else {
              // Initialize district quota if not exists
              transaction.set(quotaRef, {
                id: distCodeForQuota,
                districtName: DISTRICTS.find(d => d.code === distCodeForQuota)?.name || distCodeForQuota,
                total: 398, // Using the user's mentioned number as potential default or just standard
                used: 1
              });
            }
          }

          let nextSerial = (metaDoc.data()?.count || 1000) + 1;
          transaction.set(metadataRef, { count: nextSerial }, { merge: true });

          const memberDistCode = getDistrictCode(values.district || 'MLP').toUpperCase();
          const assemblyCode = getAssemblyCode(values.assemblyConstituency || '').toUpperCase();
          const finalId = generateNewMembershipId(values.district || 'MLP', values.assemblyConstituency || '', nextSerial, INDIA_STATE_CODES[values.state || 'Kerala'] || 'KL');

          const isMainAdminFinal = MAIN_ADMINS.some(e => e.toLowerCase() === (user?.email || '').toLowerCase());
          // Increment count for Operators and Second Admins if they have a real profile document
          if (user?.role === 'operator' || (user?.role === 'admin' && !isMainAdminFinal)) {
            const operatorRef = doc(db, 'users', user.uid);
            // Use set with merge to avoid failure if document doesn't exist
            transaction.set(operatorRef, {
              quotaUsed: increment(1)
            }, { merge: true });
          }

          const isBulk = orgSettings?.registrationMode === 'bulk';
          const isAdminAccount = values.role === 'admin' || values.role === 'operator';
          
          // Manual admin additions have expired validity by default from the start (as requested by user)
          const expiry = new Date('2026-04-15T12:00:00Z'); // Expired on April 15, 2026

          const offlineMemberData: any = {
            uid,
            ...values,
            mobile: cleanMobile,
            email: finalEmail, // USE SANITIZED EMAIL
            registrationDate: new Date('2025-04-15T12:00:00Z'), // Joining / Registration Date set to April 2025
            membershipId: finalId,
            status: 'active', // Auto-approved
            isPaid: true,
            isApproved: true,
            issueDate: new Date('2025-04-15T12:00:00Z'),
            expiryDate: expiry,
            isAdmin: isAdminAccount,
            role: values.role || 'member',
            quota: values.quota || 0,
            quotaUsed: 0,
            registeredBy: user?.uid, // Track who added this member
            registeredByName: user?.name || 'Admin', // Store name for display
            serialNo: nextSerial,
            waStatus: isBulk ? 'Pending' : 'Sent',
            stateCode: 'KL',
            districtCode: memberDistCode,
            constituencyCode: assemblyCode,
            membership_type: 'ADHOC_MEMBER',
            isQuotaCounted: countsTowardQuota
          };
          transaction.set(userRef, offlineMemberData);
          newlyCreatedUser = offlineMemberData as UserProfile;
        });
      } catch (error: any) {
        const errMsg = error?.message || String(error);
        const errCode = error?.code || '';
        const isOfflineError = 
          errMsg.toLowerCase().includes('offline') || 
          errMsg.toLowerCase().includes('connection') || 
          errMsg.toLowerCase().includes('could not reach') || 
          errMsg.toLowerCase().includes('backend') ||
          errMsg.toLowerCase().includes('timeout') ||
          errMsg.toLowerCase().includes('unavailable') ||
          errCode === 'unavailable';

        if (isOfflineError) {
          // A locally calculated serial followed by direct writes is not atomic and
          // can allocate the same statewide serial to simultaneous registrations.
          // Fail safely; no member/payment record is fabricated or partially written.
          throw new Error('Secure statewide member ID allocation is temporarily unavailable. No member record was created; please retry when the database connection is restored.');
        } else {
          throw error;
        }
      }

      if (newlyCreatedUser) {
        setMembers(prev => [newlyCreatedUser!, ...prev]);
      }

      toast.success('അംഗത്തെ വിജയകരമായി ചേർത്തു (Member added successfully).', { id: loadingToast });
      return uid;
    } catch (error: any) {
      console.error("Add Offline Error:", error);
      let errorMsg = 'അംഗത്തെ ചേർക്കുന്നതിൽ പരാജയപ്പെട്ടു (Failed to add member)';
      let technicalDetail = '';
      
      if (error.message && error.message.includes("District quota exhausted")) {
        errorMsg = "ഈ ജില്ലക്ക് അനുവദിച്ച എൻട്രികളുടെ എണ്ണം കഴിഞ്ഞിരിക്കുന്നു. (District quota exhausted)";
      } else if (error.code === 'auth/weak-password') {
        errorMsg = "പാസ്സ്‌വേർഡ് വളരെ ലളിതമാണ്. കുറഞ്ഞത് 6 അക്കങ്ങൾ വേണം. (Password too weak)";
      } else if (error.code === 'permission-denied' || error.message?.includes('permission-denied')) {
        errorMsg = "അനുമതി നിഷേധിച്ചു. നിങ്ങൾ ശരിയായ അഡ്മിൻ അക്കൗണ്ടാണോ ഉപയോഗിക്കുന്നത് എന്ന് പരിശോധിക്കുക. (Permission denied. Please check your admin account.)";
      } else if (error.message) {
        // Try to extract from FirestoreErrorInfo if it's there
        try {
          const parsed = JSON.parse(error.message);
          if (parsed.error) technicalDetail = parsed.error;
        } catch (e) {
          technicalDetail = error.message;
        }
      }

      // Make error more user-friendly
      const finalMsg = technicalDetail && !technicalDetail.toLowerCase().includes('firestore') && !technicalDetail.toLowerCase().includes('database')
        ? `${errorMsg}: ${technicalDetail}` 
        : errorMsg;
      
      toast.error(finalMsg, { id: loadingToast, duration: 6000 });
      try {
        handleFirestoreError(error, OperationType.WRITE, 'users');
      } catch (e) {
        // Already handled
      }
      return null;
    }
  };

  const handleUpdateMember = async (uid: string, data: Partial<UserProfile>) => {
    const loadingToast = toast.loading('Updating details...');
    try {
      const existingMember = members.find(m => m.uid === uid);
      const currentEmail = (user?.email || '').toLowerCase().trim();
      const isMainAdminEditor = isMainAdminAccount(auth.currentUser?.email, user);
      // Defense in depth: district/operator accounts can update profile/contact
      // fields only. They cannot alter membership identity, serial sequence,
      // joining/renewal/expiry dates, payment state or approval state.
      const districtEditableKeys = new Set([
        'name','mobile','address','postOffice','pincode','bloodGroup','assemblyConstituency'
      ]);
      const finalData: Partial<UserProfile> = {};
      Object.entries(data || {}).forEach(([key, value]) => {
        if (isMainAdminEditor || districtEditableKeys.has(key)) {
          (finalData as any)[key] = value;
        }
      });

      // If we are explicitly setting isApproved to true in an update, 
      // ensure status is active and issueDate is set (Request #3)
      if (isMainAdminEditor && data.isApproved === true) {
        finalData.status = 'active';
        finalData.issueDate = serverTimestamp();
        finalData.renewalPending = false;
        
        // Also set expiry if it doesn't have one
        if (!data.expiryDate && (!existingMember || !existingMember.expiryDate)) {
          const expiry = new Date();
          expiry.setFullYear(expiry.getFullYear() + 1);
          finalData.expiryDate = expiry;
        }
      }

      // Automatically recalculate membership ID if constituency or district is updated/changed
      if (existingMember) {
        const isNaInId = existingMember.membershipId && (existingMember.membershipId.toUpperCase().includes('-NA-') || existingMember.membershipId.toUpperCase().includes('/NA/'));
        const hasNewDistrict = data.district !== undefined && data.district !== existingMember.district;
        const hasNewAssembly = data.assemblyConstituency !== undefined && data.assemblyConstituency !== existingMember.assemblyConstituency;

        if (isMainAdminEditor && (hasNewDistrict || hasNewAssembly || (isNaInId && data.assemblyConstituency && data.assemblyConstituency !== 'NA' && data.assemblyConstituency !== ''))) {
          const rawDistrict = data.district !== undefined ? data.district : existingMember.district;
          const rawAssembly = data.assemblyConstituency !== undefined ? data.assemblyConstituency : existingMember.assemblyConstituency;

          const distCode = getDistrictCode(rawDistrict || 'MLP').toUpperCase();
          const assemblyCode = getAssemblyCode(rawAssembly || '').toUpperCase();

          // Retain the serial number suffix
          let serialSuffixRef = 1001;
          let serialSuffixStr = '1001';
          if (existingMember.serialNo) {
            serialSuffixRef = existingMember.serialNo;
            serialSuffixStr = String(existingMember.serialNo);
          } else if (existingMember.membershipId) {
            const parts = existingMember.membershipId.split(/[\/-]/);
            const rawSuffix = parts[parts.length - 1] || '1001';
            const digitsMatch = rawSuffix.match(/\d+/);
            const num = digitsMatch ? parseInt(digitsMatch[0], 10) : 1001;
            serialSuffixRef = num;
            serialSuffixStr = digitsMatch ? digitsMatch[0] : rawSuffix;
          }

          const isUpgraded = existingMember.membershipId && existingMember.membershipId.toUpperCase().startsWith('HCRS-');
          if (isUpgraded) {
            finalData.membershipId = generateNewMembershipId(rawDistrict || 'MLP', rawAssembly || '', serialSuffixRef, INDIA_STATE_CODES[(finalData.state || existingMember.state || 'Kerala')] || 'KL');
          } else {
            finalData.membershipId = `KL/${distCode}/${assemblyCode}/${serialSuffixStr.padStart(3, '0')}`;
          }
          finalData.stateCode = 'KL';
          finalData.districtCode = distCode;
          finalData.constituencyCode = assemblyCode;
        }
      }

      // Sanitize data (remove undefined)
      const cleanData: any = {};
      Object.entries(finalData).forEach(([k, v]) => {
        if (v !== undefined) {
          cleanData[k] = v;
        }
      });

      const targetMobile = existingMember?.mobile || cleanData.mobile ? String(existingMember?.mobile || cleanData.mobile).replace(/\D/g, '') : '';

      // Optimistic update in React state for matching UID only
      setMembers(prev => {
        const nextList = prev.map(m => {
          if (m.uid !== uid) return m;
          return {
            ...m,
            ...cleanData,
            status: cleanData.status || (cleanData.isApproved ? 'active' : m.status),
            isApproved: cleanData.isApproved !== undefined ? cleanData.isApproved : (cleanData.status === 'active' ? true : m.isApproved),
            renewalPending: cleanData.renewalPending !== undefined ? cleanData.renewalPending : (cleanData.status === 'active' ? false : m.renewalPending),
            issueDate: cleanData.issueDate || m.issueDate || new Date(),
            renewalDate: cleanData.renewalDate || m.renewalDate || new Date(),
            expiryDate: cleanData.expiryDate || m.expiryDate
          };
        });
        idbSet('hcrs_cached_members_list', nextList).catch(() => {});
        return nextList;
      });

      // Update logged-in user state if matching
      setUser(prev => {
        if (!prev || prev.uid !== uid) return prev;
        return {
          ...prev,
          ...cleanData,
          status: cleanData.status || (cleanData.isApproved ? 'active' : prev.status),
          isApproved: cleanData.isApproved !== undefined ? cleanData.isApproved : (cleanData.status === 'active' ? true : prev.isApproved),
          renewalPending: cleanData.renewalPending !== undefined ? cleanData.renewalPending : (cleanData.status === 'active' ? false : prev.renewalPending),
          issueDate: cleanData.issueDate || prev.issueDate || new Date(),
          renewalDate: cleanData.renewalDate || prev.renewalDate || new Date(),
          expiryDate: cleanData.expiryDate || prev.expiryDate
        };
      });

      // 1. Server API update (reliable backend fallback)
      let serverSuccess = false;
      let serverErrorMsg = '';
      try {
        const apiData = { ...cleanData };
        if (apiData.issueDate instanceof Date) apiData.issueDate = apiData.issueDate.toISOString();
        if (apiData.renewalDate instanceof Date) apiData.renewalDate = apiData.renewalDate.toISOString();
        if (apiData.expiryDate instanceof Date) apiData.expiryDate = apiData.expiryDate.toISOString();
        if (apiData.registrationDate instanceof Date) apiData.registrationDate = apiData.registrationDate.toISOString();

        const idToken = await auth.currentUser?.getIdToken();
        const res = await authenticatedFetch('/api/admin/update-member', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}) },
          body: JSON.stringify({ uid, data: apiData, mobile: targetMobile })
        });
        const json = await res.json().catch(() => null);
        if (res.ok && json && json.success) {
          serverSuccess = true;
        } else if (json && json.error) {
          serverErrorMsg = json.error;
        }
      } catch (apiErr: any) {
        console.warn("[handleUpdateMember API note]:", apiErr);
        serverErrorMsg = apiErr?.message || '';
      }

      // 2. Client Firestore SDK update
      let clientSuccess = false;
      let clientError: any = null;
      try {
        await setDoc(doc(db, 'users', uid), cleanData, { merge: true });
        clientSuccess = true;
      } catch (fsErr: any) {
        console.warn("[handleUpdateMember Firestore note]:", fsErr);
        clientError = fsErr;
      }

      if (!serverSuccess && !clientSuccess) {
        const detailMsg = clientError?.message || serverErrorMsg || 'ഡാറ്റാബേസിൽ വിവരങ്ങൾ മാറ്റാൻ സാധിച്ചില്ല. ദയവായി അഡ്മിൻ പെർമിഷൻ പരിശോധിക്കുക. (Failed to save member details to Firestore)';
        throw new Error(detailMsg);
      }

      // Automatically generate or update renewal receipt when renewal is approved
      const hasSubmittedRenewalPayment = Boolean(
        existingMember?.renewalTransactionId ||
        existingMember?.renewalPaymentDate ||
        (existingMember as any)?.renewalPaymentTime
      );
      const isRenewalApproval = cleanData.renewalPending === false && existingMember?.renewalPending === true && hasSubmittedRenewalPayment;
      if (isRenewalApproval && existingMember) {
        try {
          const serialNoStr = existingMember.serialNo ? String(existingMember.serialNo).padStart(4, '0') : '1000';
          const paymentDateStr = existingMember.renewalPaymentDate || new Date().toISOString().split('T')[0];
          const renewalYear = existingMember.renewalPaymentDate ? new Date(existingMember.renewalPaymentDate).getFullYear() : new Date().getFullYear();
          const targetTxId = existingMember.renewalTransactionId || existingMember.transactionId || '';

          // Check if a receipt already exists in subcollection to avoid duplicate ₹100 receipts
          const receiptsRef = collection(db, 'users', uid, 'receipts');
          const existingSnap = await getDocs(receiptsRef);
          
          let pendingReceiptDoc: any = null;
          let alreadyPaidThisYear = false;

          for (const docSnap of existingSnap.docs) {
            const data = docSnap.data();
            const isRenewalType = data.receiptType === 'Annual Renewal' || data.receiptType === 'Membership Renewal';
            const matchesYear = data.year === renewalYear || (data.paymentDate && new Date(data.paymentDate).getFullYear() === renewalYear);
            const matchesTx = targetTxId && (data.transactionId === targetTxId || data.paymentId === targetTxId);

            if (isRenewalType && (matchesYear || matchesTx)) {
              if (data.status === 'Pending Verification' || data.status === 'Pending') {
                pendingReceiptDoc = docSnap;
                break;
              } else if (data.status === 'Paid') {
                alreadyPaidThisYear = true;
                break;
              }
            }
          }

          if (pendingReceiptDoc) {
            // Update existing pending receipt to Paid
            await setDoc(doc(db, 'users', uid, 'receipts', pendingReceiptDoc.id), {
              status: 'Paid',
              paymentStatus: 'Renewed',
              receiptType: 'Annual Renewal',
              receiptLabel: 'Annual Renewal Receipt',
              amount: 100,
              paymentDate: paymentDateStr,
              year: renewalYear,
              updatedAt: serverTimestamp()
            }, { merge: true });
            console.log(`Updated pending renewal receipt to Paid: ${pendingReceiptDoc.id}`);
          } else if (!alreadyPaidThisYear) {
            // Add one receipt for this renewal year. Previous years remain untouched.
            const randomId = Math.floor(1000 + Math.random() * 9000);
            const receiptNo = `HCRS-REN-${serialNoStr}-${randomId}`;

            await addDoc(receiptsRef, {
              receiptNo,
              receiptType: 'Annual Renewal',
              receiptLabel: 'Annual Renewal Receipt',
              amount: 100,
              status: 'Paid',
              paymentDate: paymentDateStr,
              createdAt: serverTimestamp(),
              year: renewalYear,
              transactionId: targetTxId
            });
            console.log(`Successfully generated automatic renewal receipt: ${receiptNo}`);
          } else {
            console.log(`Renewal receipt for year ${renewalYear} already exists. Skipped duplicate creation.`);
          }
        } catch (receiptErr) {
          console.error("Non-blocking error: Failed to generate or update automatic renewal receipt:", receiptErr);
        }
      }

      // Optimistic state update:
      setMembers(prev => prev.map(m => m.uid === uid ? { 
        ...m, 
        ...cleanData,
        issueDate: (cleanData.issueDate === serverTimestamp()) ? new Date() : (cleanData.issueDate || m.issueDate),
        renewalDate: (cleanData.renewalDate === serverTimestamp()) ? new Date() : (cleanData.renewalDate || m.renewalDate)
      } : m));

      if (user && user.uid === uid) {
        setUser(prev => prev ? {
          ...prev,
          ...cleanData,
          issueDate: (cleanData.issueDate === serverTimestamp()) ? new Date() : (cleanData.issueDate || prev.issueDate),
          renewalDate: (cleanData.renewalDate === serverTimestamp()) ? new Date() : (cleanData.renewalDate || prev.renewalDate)
        } : prev);
        try {
          localStorage.setItem(`hcrs_cached_user_${uid}`, JSON.stringify({ ...user, ...cleanData }));
        } catch (e) {}
      }

      // Synchronize cached member lists in storage
      try {
        const nextList = members.map(m => m.uid === uid ? { ...m, ...cleanData } : m);
        await idbSet('hcrs_cached_members_list', nextList);
      } catch (e) {}

      toast.success('അംഗത്തിന്റെ വിവരങ്ങൾ വിജയകരമായി സേവ് ചെയ്തു (Successfully saved to Firestore)', { id: loadingToast });
    } catch (error: any) {
      console.error("[handleUpdateMember Error]:", error);
      toast.error(error?.message || 'Update failed / വിവരങ്ങൾ സേവ് ചെയ്യാൻ കഴിഞ്ഞില്ല.', { id: loadingToast });
      handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
      throw error;
    }
  };

  const handleChangePassword = async (newPin: string, redirectAfterChange = true) => {
    if (!user) return;
    const loadingToast = toast.loading('Updating password / പാസ്‌വേഡ് മാറ്റുന്നു...');
    try {
      const cleanNewPin = newPin.replace(/\D/g, '').slice(0, 6);
      if (!cleanNewPin || cleanNewPin.length !== 6) {
        throw new Error('Password must be exactly 6 digits (പാസ്‌വേഡ് കൃത്യമായി 6 അക്കങ്ങൾ വേണം)');
      }

      // 1. Update Firebase Auth password safely (graceful catch so session re-auth issues don't abort DB update)
      if (auth.currentUser) {
        try {
          await updatePassword(auth.currentUser, cleanNewPin);
          console.log("Firebase Auth password updated successfully.");
        } catch (authPassErr: any) {
          console.warn("Auth update password note (will sync Firestore and allow login via channel resolution):", authPassErr?.message);
        }
      }

      // 2. Update primary Firestore user document with new PIN & clear mustChange flags
      const userRef = doc(db, 'users', user.uid);
      await setDoc(userRef, {
        pin: cleanNewPin,
        mustChangePassword: false,
        pinResetRequested: false
      }, { merge: true });

      // If active auth session UID is different from user.uid, update auth UID doc as well
      if (auth.currentUser && auth.currentUser.uid !== user.uid) {
        try {
          await setDoc(doc(db, 'users', auth.currentUser.uid), {
            pin: cleanNewPin,
            mustChangePassword: false,
            pinResetRequested: false
          }, { merge: true });
        } catch (authDocErr) {
          console.warn("Auth UID doc sync note:", authDocErr);
        }
      }

      // 3. Sync update to all documents matching user's mobile, membershipId, or email in Firestore
      const cleanMobile = user.mobile ? String(user.mobile).replace(/\D/g, '').slice(-10) : '';
      const usersRef = collection(db, 'users');
      const updateTargets = new Set<string>();

      if (cleanMobile && cleanMobile.length === 10) {
        try {
          const qMob = query(usersRef, where('mobile', '==', cleanMobile));
          const snapMob = await getDocs(qMob);
          snapMob.docs.forEach(d => updateTargets.add(d.id));
        } catch (e) {
          console.warn("Mobile query sync note:", e);
        }
      }
      if (user.membershipId) {
        try {
          const qMem = query(usersRef, where('membershipId', '==', user.membershipId));
          const snapMem = await getDocs(qMem);
          snapMem.docs.forEach(d => updateTargets.add(d.id));
        } catch (e) {}
      }

      for (const docId of updateTargets) {
        if (docId !== user.uid && (!auth.currentUser || docId !== auth.currentUser.uid)) {
          try {
            await setDoc(doc(db, 'users', docId), {
              pin: cleanNewPin,
              mustChangePassword: false,
              pinResetRequested: false
            }, { merge: true });
          } catch (e) {
            console.warn("Target doc update note:", docId, e);
          }
        }
      }

      // 4. Update local state & members list
      const updatedUser: UserProfile = {
        ...user,
        pin: cleanNewPin,
        mustChangePassword: false,
        pinResetRequested: false
      };
      setUser(updatedUser);
      setMembers(prev => prev.map(m => (
        m.uid === user.uid || 
        (cleanMobile && String(m.mobile).replace(/\D/g, '').slice(-10) === cleanMobile) || 
        (user.membershipId && m.membershipId === user.membershipId)
      ) ? {
        ...m,
        pin: cleanNewPin,
        mustChangePassword: false,
        pinResetRequested: false
      } : m));

      try {
        localStorage.setItem(`hcrs_cached_user_${user.uid}`, JSON.stringify(updatedUser));
        if (auth.currentUser) {
          localStorage.setItem(`hcrs_cached_user_${auth.currentUser.uid}`, JSON.stringify(updatedUser));
        }
      } catch (e) {
        console.warn("Could not update cached user in localStorage:", e);
      }

      toast.success('പാസ്‌വേഡ് വിജയകരമായി മാറ്റി! (Password updated successfully)', { id: loadingToast });

      if (redirectAfterChange) {
        currentViewRef.current = 'complete-profile';
        setView('complete-profile');
        toast.info('പാസ്‌വേഡ് മാറ്റി! അടുത്തതായി താങ്കളുടെ പ്രൊഫൈൽ വിവരങ്ങൾ പരിശോധിച്ച് സേവ് ചെയ്യുക. (Please verify and save your profile details)', { duration: 6000 });
      }
    } catch (err: any) {
      console.error("Change password error:", err);
      toast.error('പാസ്‌വേഡ് മാറ്റുന്നതിൽ തടസ്സം നേരിട്ടു: ' + (err?.message || 'Error'), { id: loadingToast });
      throw err;
    }
  };

  const handleOptionalPasswordChange = async (currentPin: string, newPin: string) => {
    if (!user) return;
    const storedPin = String(user.pin || '123456').trim();
    if (currentPin !== storedPin) {
      throw new Error('നിലവിലെ PIN തെറ്റാണ്. (Current PIN is incorrect)');
    }
    if (newPin === storedPin) {
      throw new Error('പുതിയ PIN നിലവിലെ PIN-ൽ നിന്ന് വ്യത്യസ്തമായിരിക്കണം.');
    }
    await handleChangePassword(newPin, false);
  };

  const handleSaveProfile = async (updatedData: Partial<UserProfile>) => {
    if (!user) return;
    const loadingToast = toast.loading('Saving your profile...');
    try {
      const requestedName = updatedData.name?.trim();
      const requestedMobile = updatedData.mobile ? String(updatedData.mobile).replace(/\D/g, '').slice(-10) : undefined;
      const currentMobile = String(user.mobile || '').replace(/\D/g, '').slice(-10);
      const identityChanged = Boolean(
        (requestedName && requestedName !== user.name) ||
        (requestedMobile && requestedMobile !== currentMobile)
      );
      const identityData: Partial<UserProfile> = {};

      if (identityChanged) {
        if (user.identityChangeUsed === true) {
          throw new Error('പേരും മൊബൈൽ നമ്പറും ഒരിക്കൽ മാത്രമേ തിരുത്താൻ കഴിയൂ. കൂടുതൽ മാറ്റത്തിന് അഡ്മിനുമായി ബന്ധപ്പെടുക.');
        }
        if (!requestedName || requestedName.length < 2 || !requestedMobile || !/^\d{10}$/.test(requestedMobile)) {
          throw new Error('സാധുവായ പേരും 10 അക്ക മൊബൈൽ നമ്പറും നൽകുക.');
        }

        if (requestedMobile !== currentMobile) {
          const mobileMatches = await getDocs(query(collection(db, 'users'), where('mobile', '==', requestedMobile)));
          const belongsToAnotherMember = mobileMatches.docs.some((match) => {
            if (match.id === user.uid || match.id === auth.currentUser?.uid) return false;
            const data = match.data() as Partial<UserProfile>;
            return !user.membershipId || !data.membershipId || data.membershipId !== user.membershipId;
          });
          if (belongsToAnotherMember) {
            throw new Error('ഈ മൊബൈൽ നമ്പർ മറ്റൊരു അംഗം ഉപയോഗിക്കുന്നു. (Mobile number already in use)');
          }
        }

        identityData.name = requestedName;
        identityData.mobile = requestedMobile;
        identityData.identityChangeUsed = true;

        await runTransaction(db, async (transaction) => {
          const memberRef = doc(db, 'users', user.uid);
          const latest = await transaction.get(memberRef);
          if (!latest.exists()) throw new Error('Member profile not found.');
          if (latest.data().identityChangeUsed === true) {
            throw new Error('പേര്/മൊബൈൽ one-time correction ഇതിനകം ഉപയോഗിച്ചിട്ടുണ്ട്.');
          }
          transaction.set(memberRef, identityData, { merge: true });
        });

        if (auth.currentUser && auth.currentUser.uid !== user.uid) {
          await setDoc(doc(db, 'users', auth.currentUser.uid), identityData, { merge: true });
        }
      }

      // Identity fields are persisted only by the guarded transaction above.
      const { name: _name, mobile: _mobile, identityChangeUsed: _identityChangeUsed, ...safeUpdatedData } = updatedData;
      const finalData: Partial<UserProfile> = { 
        ...safeUpdatedData,
        mustCompleteProfile: false,
        profileCompleted: true 
      };
      
      const isNaInId = user.membershipId && (user.membershipId.toUpperCase().includes('-NA-') || user.membershipId.toUpperCase().includes('/NA/'));
      const hasNewDistrict = updatedData.district !== undefined && updatedData.district !== user.district;
      const hasNewAssembly = updatedData.assemblyConstituency !== undefined && updatedData.assemblyConstituency !== user.assemblyConstituency;

      if (hasNewDistrict || hasNewAssembly || (isNaInId && updatedData.assemblyConstituency && updatedData.assemblyConstituency !== 'NA' && updatedData.assemblyConstituency !== '')) {
        const rawDistrict = updatedData.district !== undefined ? updatedData.district : user.district;
        const rawAssembly = updatedData.assemblyConstituency !== undefined ? updatedData.assemblyConstituency : user.assemblyConstituency;

        const distCode = getDistrictCode(rawDistrict || 'MLP').toUpperCase();
        const assemblyCode = getAssemblyCode(rawAssembly || '').toUpperCase();

        // Retain the serial number suffix
        let serialSuffixRef = 1001;
        let serialSuffixStr = '1001';
        if (user.serialNo) {
          serialSuffixRef = user.serialNo;
          serialSuffixStr = String(user.serialNo);
        } else if (user.membershipId) {
          const parts = user.membershipId.split(/[\/-]/);
          const rawSuffix = parts[parts.length - 1] || '1001';
          const digitsMatch = rawSuffix.match(/\d+/);
          const num = digitsMatch ? parseInt(digitsMatch[0], 10) : 1001;
          serialSuffixRef = num;
          serialSuffixStr = digitsMatch ? digitsMatch[0] : rawSuffix;
        }

        const isUpgraded = user.membershipId && user.membershipId.toUpperCase().startsWith('HCRS-');
        if (isUpgraded) {
          finalData.membershipId = generateNewMembershipId(rawDistrict || 'MLP', rawAssembly || '', serialSuffixRef, INDIA_STATE_CODES[(finalData.state || user.state || 'Kerala')] || 'KL');
        } else {
          finalData.membershipId = `KL/${distCode}/${assemblyCode}/${serialSuffixStr.padStart(3, '0')}`;
        }
        finalData.stateCode = 'KL';
        finalData.districtCode = distCode;
        finalData.constituencyCode = assemblyCode;
      }

      // Sanitize data (remove undefined)
      const cleanData: any = {};
      Object.entries(finalData).forEach(([k, v]) => {
        if (v !== undefined) {
          cleanData[k] = v;
        }
      });

      // 1. Server API update (reliable backend fallback)
      try {
        await fetch('/api/update-profile', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uid: user.uid, data: cleanData, mobile: user.mobile })
        });
      } catch (apiErr) {
        console.warn("[handleSaveProfile API note]:", apiErr);
      }

      // 2. Update user document with merge: true so it's 100% resilient
      try {
        await setDoc(doc(db, 'users', user.uid), cleanData, { merge: true });
      } catch (fsErr) {
        console.warn("[handleSaveProfile Firestore note]:", fsErr);
      }

      // 3. Also ensure current auth user document is synced if UID differs
      if (auth.currentUser && auth.currentUser.uid !== user.uid) {
        await setDoc(doc(db, 'users', auth.currentUser.uid), cleanData, { merge: true }).catch(() => {});
      }

      // 4. Also synchronize to any duplicate/mobile matched records
      if (user.mobile) {
        const cleanMob = String(user.mobile).replace(/\D/g, '').slice(-10);
        if (cleanMob.length === 10) {
          try {
            const qM = query(collection(db, 'users'), where('mobile', '==', cleanMob));
            const snapM = await getDocs(qM);
            for (const d of snapM.docs) {
              if (d.id !== user.uid && (!auth.currentUser || d.id !== auth.currentUser.uid)) {
                await setDoc(doc(db, 'users', d.id), {
                  ...cleanData,
                  mustCompleteProfile: false,
                  profileCompleted: true
                }, { merge: true }).catch(() => {});
              }
            }
          } catch (e) {}
        }
      }
      
      const updatedUser: UserProfile = {
        ...user,
        ...cleanData,
        ...identityData,
        mustCompleteProfile: false,
        profileCompleted: true
      };
      setUser(updatedUser);
      setMembers(prev => prev.map(m => (m.uid === user.uid || (user.mobile && m.mobile === user.mobile)) ? {
        ...m,
        ...cleanData,
        ...identityData,
        mustCompleteProfile: false,
        profileCompleted: true
      } : m));

      try {
        localStorage.setItem(`hcrs_cached_user_${user.uid}`, JSON.stringify(updatedUser));
        if (auth.currentUser) {
          localStorage.setItem(`hcrs_cached_user_${auth.currentUser.uid}`, JSON.stringify(updatedUser));
        }
      } catch (e) {
        console.warn("Could not update cached user in localStorage:", e);
      }

      toast.success('പ്രൊഫൈൽ വിവരങ്ങൾ വിജയകരമായി സേവ് ചെയ്തു! (Profile updated successfully)', { id: loadingToast });
      setIsEditingProfile(false);
      currentViewRef.current = 'card';
      setView('card');
    } catch (error) {
      console.error("Save profile error:", error);
      toast.error('Failed to update details.', { id: loadingToast });
    }
  };

  const handleDeleteMember = async (uid: string) => {
    const existing = members.find(m => m.uid === uid);
    const shouldHardDelete = false;

    if (existing?.status === 'deleted') {
      toast.info('ഈ അംഗം ഇതിനകം deactivated ആണ്. ചരിത്ര record ശാശ്വതമായി delete ചെയ്യില്ല.');
      return;
    }

    const loadingToast = toast.loading(shouldHardDelete ? 'അംഗത്തെ ശാശ്വതമായി ഒഴിവാക്കുന്നു...' : 'Deactivating member profile...');
    console.log(`Attempting to ${shouldHardDelete ? 'permanently delete' : 'deactivate'} document:`, uid);
    try {
      const userRef = doc(db, 'users', uid);

      // Decrement quotas if the member is not already at a 'deleted' status
      if (existing && existing.status !== 'deleted') {
        const countsTowardQuota = existing.isQuotaCounted ?? (
          existing.membership_type !== 'LIFE_MEMBER' && 
          existing.membershipType !== 'LIFE_MEMBER'
        );

        if (countsTowardQuota) {
          try {
            const rawDistrict = existing.district || existing.districtCode || 'MLP';
            const distCode = getDistrictCode(rawDistrict).toUpperCase();
            const quotaRef = doc(db, 'districtQuotas', distCode);
            await updateDoc(quotaRef, {
              used: increment(-1)
            });
            console.log(`Successfully decremented district quota (${distCode}) used count.`);
          } catch (quotaErr) {
            console.error("Non-blocking error: Failed to decrement district quota:", quotaErr);
          }
        }

        if (existing.registeredBy) {
          try {
            const operatorRef = doc(db, 'users', existing.registeredBy);
            await updateDoc(operatorRef, {
              quotaUsed: increment(-1)
            });
            console.log(`Successfully decremented operator (${existing.registeredBy}) quotaUsed count.`);
          } catch (opErr) {
            console.error("Non-blocking error: Failed to decrement operator quota:", opErr);
          }
        }
      }
      
      if (shouldHardDelete) {
        // Complete hard delete from Firestore
        await deleteDoc(userRef);
        
        // Optimistic state update: remove permanently
        setMembers(prev => prev.filter(m => m.uid !== uid));
        
        toast.success('അംഗത്തെ വിജയകരമായി ഡാറ്റാബേസിൽ നിന്ന് പൂർണ്ണമായും ഒഴിവാക്കി. (Deleted permanently.)', { id: loadingToast });
      } else {
        // Update status to deleted instead of hard delete
        await updateDoc(userRef, {
          status: 'deleted',
          deletedAt: serverTimestamp(),
          deletedBy: auth.currentUser?.email
        });
        
        // Optimistic state update: mark as deleted
        setMembers(prev => prev.map(m => m.uid === uid ? { ...m, status: 'deleted' } : m));
        
        toast.success('Member deactivated and hidden.', { id: loadingToast });
      }
      console.log(`${shouldHardDelete ? 'Hard' : 'Soft'}-deleted user successfully: ${uid}`);
    } catch (error: any) {
      console.error("Deletion/Deactivation failed:", error);
      let msg = 'Failed to delete/deactivate. ';
      if (error.code === 'permission-denied') {
        msg += 'Permission denied. Please ensure you are logged in as admin.';
      } else {
        msg += error.message || 'Check your connection.';
      }
      toast.error(msg, { id: loadingToast });
      handleFirestoreError(error, OperationType.DELETE, `users/${uid}`);
    }
  };

  const handleResetPin = async (uid: string) => {
    if (!window.confirm('ഈ അംഗത്തിന്റെ പാസ്‌വേഡ് 123456 ആയി റീസെറ്റ് ചെയ്യണമെന്ന് ഉറപ്പാണോ? ആദ്യ ലോഗിനിൽ ഇവർക്ക് പുതിയ പാസ്‌വേഡ് മാറ്റാനുള്ള നിർദ്ദേശം ലഭിക്കും. (Reset password to 123456?)')) return;
    
    const loadingToast = toast.loading('Resetting password to 123456...');
    try {
      const userRef = doc(db, 'users', uid);
      const targetMember = members.find(m => m.uid === uid);
      
      await setDoc(userRef, {
        pin: '123456',
        mustChangePassword: true,
        pinResetRequested: true,
        mustCompleteProfile: false
      }, { merge: true });
      
      // Also update any other records with the same mobile number to ensure full synchronization
      if (targetMember?.mobile) {
        const cleanMobile = String(targetMember.mobile).replace(/\D/g, '').slice(-10);
        if (cleanMobile.length === 10) {
          try {
            const qMob = query(collection(db, 'users'), where('mobile', '==', cleanMobile));
            const snap = await getDocs(qMob);
            for (const d of snap.docs) {
              if (d.id !== uid) {
                await updateDoc(doc(db, 'users', d.id), {
                  pin: '123456',
                  mustChangePassword: true,
                  pinResetRequested: true,
                  mustCompleteProfile: false
                }).catch(e => console.warn("Non-blocking secondary reset note:", e));
              }
            }
          } catch (syncErr) {
            console.warn("Non-blocking secondary reset query error:", syncErr);
          }
        }
      }
      
      // Optimistic state update:
      setMembers(prev => prev.map(m => (m.uid === uid || (targetMember?.mobile && m.mobile === targetMember.mobile)) ? {
        ...m,
        pin: '123456',
        mustChangePassword: true,
        pinResetRequested: true,
        mustCompleteProfile: false
      } : m));
      
      toast.success('പാസ്‌വേഡ് 123456 ആയി റീസെറ്റ് ചെയ്തു! അംഗം അടുത്ത ലോഗിനിൽ പുതിയ പാസ്‌വേഡ് മാറ്റേണ്ടതാണ്.', { id: loadingToast, duration: 5000 });
    } catch (error: any) {
      console.error("Reset password failed:", error);
      toast.error('Password reset failed: ' + (error?.message || 'Error'), { id: loadingToast });
    }
  };

  const handleBulkResetAllPins = async () => {
    if (!window.confirm('എല്ലാ അംഗങ്ങളുടെയും പാസ്‌വേഡ് 123456 ആക്കി റീസെറ്റ് ചെയ്യണമെന്ന് ഉറപ്പാണോ? ആദ്യമായി ലോഗിൻ ചെയ്യുമ്പോൾ പുതിയ പാസ്‌വേഡ് മാറ്റാനുള്ള പേജ് വരും, ഒരിക്കൽ മാറ്റിയാൽ പിന്നീട് നേരിട്ട് കാർഡിലേക്ക് പ്രവേശിക്കാം. (Bulk reset all passwords to 123456?)')) return;

    const loadingToast = toast.loading('എല്ലാ അംഗങ്ങളുടെയും പാസ്‌വേഡ് 123456 ആക്കുന്നു (Resetting all passwords to 123456)...');
    try {
      const usersRef = collection(db, 'users');
      const snap = await getDocs(usersRef);
      let totalUpdated = 0;
      
      let batch = writeBatch(db);
      let batchCount = 0;

      for (const docSnap of snap.docs) {
        const data = docSnap.data();
        const docEmail = (data.email || '').toLowerCase().trim();
        const isSuperAdm = MAIN_ADMINS.some(adm => adm.toLowerCase() === docEmail);
        if (isSuperAdm) continue;

        batch.update(docSnap.ref, {
          pin: '123456',
          mustChangePassword: true,
          pinResetRequested: true,
          mustCompleteProfile: false
        });
        batchCount++;
        totalUpdated++;

        if (batchCount >= 400) {
          await batch.commit();
          batch = writeBatch(db);
          batchCount = 0;
        }
      }

      if (batchCount > 0) {
        await batch.commit();
      }

      // Optimistic update of local members list
      setMembers(prev => prev.map(m => {
        const docEmail = (m.email || '').toLowerCase().trim();
        const isSuperAdm = MAIN_ADMINS.some(adm => adm.toLowerCase() === docEmail);
        if (isSuperAdm) return m;
        return {
          ...m,
          pin: '123456',
          mustChangePassword: true,
          pinResetRequested: true,
          mustCompleteProfile: false
        };
      }));

      toast.success(`ആകെ ${totalUpdated} അംഗങ്ങളുടെ പാസ്‌വേഡ് 123456 ആക്കി മാറ്റി. ആദ്യ ലോഗിനിൽ പുതിയ പാസ്‌വേഡ് മാറ്റാൻ ആവശ്യപ്പെടും!`, { id: loadingToast, duration: 6000 });
    } catch (error: any) {
      console.error("Bulk reset failed:", error);
      toast.error('Bulk password reset failed: ' + (error?.message || 'Error'), { id: loadingToast });
    }
  };

  const handleUpdatePhoto = async (photo: File, targetUid?: string) => {
    const uid = targetUid || user?.uid;
    if (!uid) return;

    const loadingToast = toast.loading('Updating photo...');
    try {
      const compressedPhoto = await compressImage(photo, 800, 800, 0.8);
      let photoUrl = '';
      
      try {
        const photoRef = ref(storage, `photos/${uid}_profile.jpg`);
        // Use a 6 second timeout for storage upload
        const uploadPromise = uploadBytes(photoRef, compressedPhoto).then(res => getDownloadURL(res.ref));
        const timeoutPromise = new Promise<string>((_, reject) => setTimeout(() => reject(new Error('Storage timeout')), 6000));
        photoUrl = await Promise.race([uploadPromise, timeoutPromise]);
      } catch (storageErr) {
        console.warn("Storage upload skipped or timed out, using local Data URL fallback:", storageErr);
        photoUrl = await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = (e) => resolve((e.target?.result as string) || '');
          reader.readAsDataURL(compressedPhoto);
        });
      }
      
      if (photoUrl && !photoUrl.startsWith('data:')) {
        await updateDoc(doc(db, 'users', uid), { photoUrl }).catch(() => {});
      }
      
      // Update local state
      if (uid === user?.uid) {
        setUser(prev => prev ? { ...prev, photoUrl } : null);
      }
      
      // Also update members list if loaded
      setMembers(prev => prev.map(m => m.uid === uid ? { ...m, photoUrl } : m));
      
      toast.success('Photo updated successfully!', { id: loadingToast });
    } catch (error: any) {
      console.error("Error updating photo:", error);
      toast.error('Failed to update photo: ' + (error?.message || 'Error'), { id: loadingToast });
    }
  };

  const handleUpdateDistrictQuota = async (districtCode: string, total: number) => {
    try {
      const quotaRef = doc(db, 'districtQuotas', districtCode);
      const district = DISTRICTS.find(d => d.code === districtCode);
      await setDoc(quotaRef, {
        id: districtCode,
        districtName: district?.name || districtCode,
        total
      }, { merge: true });
      setDistrictQuotas(prev => ({ ...prev, [districtCode]: total }));
      toast.success(`Quota updated for ${districtCode}`);
    } catch (error) {
      console.error("Error updating district quota:", error);
      toast.error('Failed to update quota');
    }
  };

  const handleSyncQuotas = async () => {
    const loadingToast = toast.loading('Syncing district quotas...');
    try {
      const counts: Record<string, number> = {};
      DISTRICTS.forEach(d => { counts[d.code] = 0; });

      members.forEach(m => {
        const dCode = m.district ? getDistrictCode(m.district) : null;
        if (dCode && counts[dCode] !== undefined) {
          if (m.status === 'deleted' || m.deletedAt) return;
          
          const mType = (m.membership_type || m.membershipType || '').toUpperCase();
          if (mType.includes('LIFE')) return;

          if (m.email && MAIN_ADMINS.includes(m.email.toLowerCase())) return;

          if (counts[dCode] !== undefined) {
            counts[dCode] += 1;
          }
        }
      });

      for (const districtCode of Object.keys(counts)) {
        const count = counts[districtCode];
        const quotaRef = doc(db, 'districtQuotas', districtCode);
        const district = DISTRICTS.find(d => d.code === districtCode);
        await setDoc(quotaRef, {
          id: districtCode,
          districtName: district?.name || districtCode,
          used: count
        }, { merge: true });
      }

      setDistrictQuotasUsed(counts);
      toast.success('District quotas synced!', { id: loadingToast });
    } catch (error) {
      console.error("Error syncing quotas:", error);
      toast.error('Failed to sync quotas', { id: loadingToast });
    }
  };

  if (view === 'loading') {
    return (
      <div className="min-h-screen bg-[#FAF9FC] flex items-center justify-center p-4">
        <div className="bg-white border-2 border-slate-100 p-8 rounded-[40px] shadow-xl shadow-slate-200/50 max-w-sm w-full space-y-6">
           <div className="flex items-center gap-4 text-left">
              <div className="w-10 h-10 rounded-2xl bg-brand-blue/10 flex items-center justify-center text-brand-blue">
                 <ShieldCheck className="w-5 h-5" />
              </div>
              <div>
                 <p className="text-xs font-black text-slate-900 uppercase">Verifying Network</p>
                 <p className="text-[10px] font-bold text-slate-400">Please wait while loading</p>
              </div>
           </div>
        </div>
      </div>
    );
  }

  const maintenanceMode = orgSettings?.maintenanceMode;
  const districtEntry = resolveDistrictFromSlugOrCode(sessionStorage.getItem('hcrs_district_intent'));
  const mainAccount = isMainAdminAccount(auth.currentUser?.email);
  const canOpenMainAdmin = mainAccount && !districtEntry;
  const authenticatedDistrict = getDistrictAdminDistrict(auth.currentUser?.email) || (mainAccount ? districtEntry : null);
  const districtConsoleUser: UserProfile | null = user ? { ...user, district: authenticatedDistrict || user.district } : null;
  const showDistrictConsole = Boolean(districtConsoleUser && (districtConsoleUser.role === 'operator' || authenticatedDistrict || (districtConsoleUser.district && (districtConsoleUser.role === 'admin' || districtConsoleUser.isAdmin))));

  return (
    <div className="min-h-screen bg-[#FAF9FC] w-full max-w-full overflow-x-hidden min-w-0">
      {(() => {
        if (maintenanceMode) {
          return (
            <div className="bg-slate-800 text-slate-100 px-4 py-2.5 font-sans font-semibold text-center text-xs md:text-sm flex flex-col sm:flex-row items-center justify-center gap-1.5 border-b border-slate-700 animate-in slide-in-from-top duration-500 sticky top-0 z-50 shadow-md">
              <div className="flex items-center gap-1.5 justify-center">
                <AlertTriangle className="w-4 h-4 shrink-0 text-amber-500 animate-pulse" />
                <span>സാങ്കേതിക തകരാർ കാരണം സർവീസ് താത്കാലികമായി ലഭ്യമല്ല. ദയവായി പിന്നീട് വീണ്ടും ശ്രമിക്കുക.</span>
              </div>
            </div>
          );
        }
        return null;
      })()}
      {view === 'landing' && user && (
        <div className="sticky top-0 z-[60] w-full bg-[#142039] text-white px-3 py-2 flex items-center justify-between gap-2 shadow-md">
          <span className="text-xs font-bold truncate">നിങ്ങൾ ലോഗിൻ ചെയ്തിട്ടുണ്ട് • {user.name}</span>
          <button type="button" onClick={() => setView(lastAppViewRef.current as any)} className="shrink-0 h-8 px-3 rounded-lg bg-amber-400 text-[#142039] text-xs font-black cursor-pointer">ഡാഷ്ബോർഡിലേക്ക് →</button>
        </div>
      )}
      {view === 'landing' && (
        <LandingPage 
          announcements={announcements}
          onAccept={handleAcceptTerms} 
          onRenew={handleRenewClick}
          onLoginClick={() => setView('login')} 
          onGoogleLogin={handleGoogleLogin}
          onGalleryClick={() => setView('gallery')}
          onRenewWithMobile={(mobile) => {
            setPrefilledMobile(mobile);
            setView('renewal');
          }}
          onRegisterWithMobile={(mobile) => {
            setPrefilledMobile(mobile);
            setView('register');
          }}
          onLoginDirect={(mobile, pin) => handleLogin({ email: mobile, pin }, 'landing')}
          onJanamailClick={() => {
            setView('janamail');
            if (typeof window !== 'undefined') {
              window.history.pushState({}, '', '/janamail');
            }
          }}
          onELedgerClick={() => {
            setView('eledger');
            if (typeof window !== 'undefined') {
              window.history.pushState({}, '', '/eledger');
            }
          }}
        />
      )}

      {view === 'eledger' && (
        <div className="animate-in fade-in duration-500 w-full max-w-full overflow-x-hidden min-w-0">
          <ELedgerModule onBackToWebsite={() => {
            setView('landing');
            if (typeof window !== 'undefined') {
              window.history.pushState({}, '', '/');
            }
          }} />
        </div>
      )}

      {view === 'janamail' && (
        <div className="animate-in fade-in slide-in-from-bottom-4 duration-700">
          <OperationJanamail onBack={() => {
            setView('landing');
            if (typeof window !== 'undefined') {
              window.history.pushState({}, '', '/');
            }
          }} />
        </div>
      )}

      {view === 'gallery' && (
        <GalleryPage 
          onBack={() => setView('landing')} 
          onLoginClick={() => setView('login')}
        />
      )}
      
      {view === 'register' && (
        <div className="animate-in fade-in slide-in-from-bottom-4 duration-700">
           <RegistrationForm 
             onSubmit={handleRegistration} 
             districtQuotas={districtQuotas}
             districtQuotasUsed={districtQuotasUsed}
             initialMobile={prefilledMobile}
           />
           <div className="text-center pb-12">
              <Button variant="ghost" onClick={() => setView('landing')} className="text-foreground/30 font-black uppercase text-[10px] tracking-widest hover:text-brand-blue transition-colors">
                Return to Guidelines
              </Button>
            </div>
        </div>
      )}

      {view === 'renewal' && (
        <div className="animate-in fade-in slide-in-from-bottom-4 duration-700">
           <RenewalForm 
             onBack={() => setView('landing')} 
             onSuccess={(member) => {
               setUser(member);
               setView('card');
             }} 
             initialMobile={prefilledMobile}
           />
        </div>
      )}

      {view === 'login' && (
        <div className="animate-in fade-in slide-in-from-bottom-4 duration-700">
           {sessionStorage.getItem('hcrs_district_intent') && <p className="text-center font-bold p-4">District Admin — {getDistrictName(sessionStorage.getItem('hcrs_district_intent'))} — Login with your assigned account</p>}
           <LoginForm 
            onLogin={handleLogin} 
            onGoogleLogin={handleGoogleLogin} 
            onBack={() => setView('landing')} 
            onRegisterClick={(mob) => {
              if (mob) setPrefilledMobile(mob.replace(/\D/g, '').slice(-10));
              setView('register');
            }}
            isLoading={isLoggingIn}
          />
        </div>
      )}

      {view === 'change-password' && user && (
        <div className="animate-in fade-in slide-in-from-bottom-4 duration-700 min-h-screen flex flex-col items-center py-6 px-4">
          <ChangePasswordForm 
            user={user}
            onPasswordChanged={handleChangePassword}
            onLogout={handleLogout}
          />
        </div>
      )}

      {view === 'complete-profile' && user && (
        <div className="animate-in fade-in slide-in-from-bottom-4 duration-700 min-h-screen flex flex-col items-center py-6 px-4">
          <div className="w-full max-w-lg">
            <ProfileEditForm 
              user={user} 
              onSave={handleSaveProfile} 
              onCancel={handleLogout} 
              isMandatory={true}
            />
          </div>
        </div>
      )}

      {view === 'card' && user && (
        <div className="animate-in fade-in slide-in-from-bottom-4 duration-700 min-h-screen flex flex-col items-center py-6 px-4">
          {/* Dashboard Header with Logo */}
          {!isScreenshotMode && (
            <div className="relative w-full max-w-[720px] mb-4 flex flex-col sm:flex-row items-center justify-between gap-4 bg-white p-4 sm:p-5 rounded-2xl border border-slate-200 shadow-md">
              <button type="button" onClick={() => setView('landing')} className="absolute left-2 top-2 h-9 px-2.5 rounded-xl border border-slate-200 bg-white text-slate-700 text-xs font-black flex items-center gap-1 hover:bg-slate-50 cursor-pointer" aria-label="ഹോം പേജിലേക്ക്">
                <ArrowLeft className="w-4 h-4" /> ഹോം
              </button>
              <div className="flex items-center gap-4 sm:gap-5 pt-6 sm:pt-0 sm:pl-16">
                <Logo size="sm" className="w-16 h-16 sm:w-20 sm:h-20 shrink-0" />
                <div>
                  <h1 className="text-sm sm:text-base md:text-lg font-black text-slate-900 tracking-wide uppercase leading-tight">HIGHRICH COMMUNITY REVIVAL SOCIETY</h1>
                  <p className="text-xs sm:text-sm font-extrabold text-amber-600 uppercase tracking-widest mt-1">
                    {String(user.membership_type || user.membershipType || '').toUpperCase().includes('LIFE') ? 'Life Member' : (user.isAdmin ? 'Admin Console' : 'District Ad Hoc Member')}
                  </p>
                </div>
              </div>
            </div>
          )}

          {isEditingProfile ? (
            <div className="w-full max-w-lg">
              <ProfileEditForm 
                user={user} 
                onSave={handleSaveProfile} 
                onCancel={() => setIsEditingProfile(false)} 
                isMandatory={false}
                onPasswordChange={handleOptionalPasswordChange}
              />
            </div>
          ) : (
            isScreenshotMode ? (
              <div className="w-full flex items-center justify-center">
                <MembershipCard
                  member={user}
                  showCelebration={showCelebration}
                  onUpdatePhoto={handleUpdatePhoto}
                  onScreenshotModeChange={setIsScreenshotMode}
                />
              </div>
            ) : (() => {
              const formCount = userSubmittedClaims.length;
              const shownCount = Math.min(formCount, MAX_FORMS);
              const remainingForms = Math.max(0, MAX_FORMS - formCount);
              const totalPendingSum = userSubmittedClaims.reduce((s, c) => s + (Number(c.totalPending) || 0), 0);
              const totalPaidSum = userSubmittedClaims.reduce((s, c) => s + (Number(c.totalPaid) || 0), 0);
              const totalReceivedSum = userSubmittedClaims.reduce((s, c) => s + (Number(c.totalReceived) || 0), 0);
              const hasCompanyVerification = userSubmittedClaims.some((c: any) => c.companyVerification);
              const companyBalanceSum = userSubmittedClaims.reduce((s, c: any) => s + (Number(c.companyVerification?.finalNetBalance) || 0), 0);
              const inr = (n: number) => `₹${(Number(n) || 0).toLocaleString('en-IN')}`;
              const sortedClaims = [...userSubmittedClaims].sort((a, b) => familyOrder(a) - familyOrder(b));
              const claimNameOf = (claim: any, idx: number) => claim.userName || claim.claimantName || claim.name || claim.spouseName || claim.parentName || claim.childName || claim.selfName || claim.personalDetails?.fullName || (!claim.relation || claim.relation === 'Self' ? user.name : '') || `അംഗം ${idx + 1}`;
              const relMlOf = (claim: any) => {
                const r = String(claim?.relation || '').trim();
                if (r === 'Spouse') return 'ഭാര്യ/ഭർത്താവ്';
                if (r === 'Parent') return 'മാതാവ്/പിതാവ്';
                return relationLabelOf(claim, 'ml');
              };
              const isStaffUser = !!(user.isAdmin || user.role === 'admin' || user.role === 'operator');
              const isPendingMember = user.status === 'pending';
              const isRenewalPending = !!user.renewalPending && !hasFutureExpiry;
              const formLocked = isRenewalPending || isPendingMember || !!isExpired;
              const canRenew = !!isExpired && !user.renewalPending;
              const statusChip = isPendingMember || isRenewalPending
                ? { label: 'Pending', cls: 'bg-amber-400 text-slate-950' }
                : isExpired
                ? { label: 'Expired', cls: 'bg-rose-500 text-white' }
                : { label: 'Active', cls: 'bg-emerald-400 text-slate-950' };
              const expiryText = isLifeMember ? 'ആജീവനാന്തം' : (memberExpiryDate ? formatDMY(memberExpiryDate) : '—');
              const distInfo = getMemberDistrictWhatsApp(user);
              const openDistrictHelpdesk = () => {
                const greeting = `*HCRS Customer Care Support Request*%0A%0A*Member Name:* ${encodeURIComponent(user.name || '')}%0A*Membership ID:* ${encodeURIComponent(user.membershipId || '')}%0A*District:* ${encodeURIComponent(distInfo.name)}%0A*Mobile:* ${encodeURIComponent(user.mobile || '')}%0A%0A_Hello Customer Care, I need assistance with my HCRS profile._`;
                let targetUrl = distInfo.url;
                if (targetUrl.includes('wa.me')) {
                  const sep = targetUrl.includes('?') ? '&' : '?';
                  targetUrl = `${targetUrl}${sep}text=${greeting}`;
                }
                window.open(targetUrl, '_blank');
              };
              const openStatementForm = () => setView('support');
              const toggleIdCard = () => {
                const next = !showIdCard;
                setShowIdCard(next);
                if (next) {
                  setTimeout(() => document.getElementById('member-id-card-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120);
                }
              };

              return (
                <div className="w-full max-w-[720px] mx-auto flex flex-col gap-4 mt-1 px-1 text-left">
                  {/* 1. NAVY HEADER CARD */}
                  <div className="rounded-2xl p-5 sm:p-6 text-white shadow-lg" style={{ backgroundColor: '#142039' }}>
                    {showCelebration && (
                      <div className="mb-3 animate-bounce">
                        <Badge className="bg-amber-400 text-slate-950 px-4 py-1 rounded-full text-xs font-black uppercase tracking-widest">Congratulations!</Badge>
                      </div>
                    )}
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-slate-300">സ്വാഗതം</p>
                        <h2 className="text-xl sm:text-2xl font-black leading-tight capitalize break-words">{user.name || 'Member'}</h2>
                        <p className="text-xs sm:text-sm font-bold text-slate-300 mt-1">
                          Membership ID: <span className="font-mono text-amber-300">{user.membershipId || '—'}</span>
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={openStatementForm}
                        className="shrink-0 text-xs sm:text-sm font-black text-amber-300 hover:text-amber-200 underline-offset-4 hover:underline cursor-pointer whitespace-nowrap mt-1"
                      >
                        ഫോം: {shownCount}/{MAX_FORMS} സമർപ്പിച്ചു ›
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-3 mt-4">
                      <div className="rounded-xl p-3 bg-white/10 border border-white/10">
                        <span className={`inline-block text-xs font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full ${statusChip.cls}`}>
                          {statusChip.label}
                        </span>
                        <p className="text-xs font-bold text-slate-300 mt-2">കാലാവധി</p>
                        <p className="text-sm sm:text-base font-black font-mono">{expiryText}</p>
                      </div>
                      <button
                        type="button"
                        onClick={toggleIdCard}
                        className="rounded-xl p-3 bg-white text-[#142039] flex flex-col items-center justify-center gap-1.5 hover:bg-slate-100 active:scale-[0.98] transition-all cursor-pointer shadow-sm"
                      >
                        {showIdCard ? <EyeOff className="w-7 h-7" /> : <Eye className="w-7 h-7" />}
                        <span className="text-sm font-black">{showIdCard ? 'കാർഡ് മറയ്ക്കുക' : 'കാർഡ് കാണുക'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Compact alert strip (registration pending / renewal pending / expired) */}
                  {isRenewalPending ? (
                    <div className="rounded-2xl px-4 py-3 bg-amber-50 border border-amber-300 text-amber-950 flex items-start gap-2.5">
                      <RefreshCw className="w-4 h-4 mt-0.5 shrink-0 animate-spin text-amber-700" />
                      <p className="text-xs sm:text-sm font-bold leading-relaxed">
                        പുതുക്കൽ പരിശോധനയിൽ: താങ്കളുടെ ₹100 പുതുക്കൽ അടവ് അഡ്മിൻ പരിശോധിക്കുകയാണ്. കഴിഞ്ഞാൽ ഫോം ഉടൻ ലഭ്യമാകും.
                      </p>
                    </div>
                  ) : isPendingMember ? (
                    <div className="rounded-2xl px-4 py-3 bg-amber-50 border border-amber-300 text-amber-950 flex items-start gap-2.5">
                      <Clock className="w-4 h-4 mt-0.5 shrink-0 text-amber-700" />
                      <p className="text-xs sm:text-sm font-bold leading-relaxed">
                        രജിസ്ട്രേഷൻ പരിശോധനയിൽ: അഡ്മിൻ പേയ്മെന്റ് വെരിഫൈ ചെയ്തുകഴിഞ്ഞാൽ കാർഡ് ആക്റ്റീവ് ആകുകയും ഫോം ലഭ്യമാകുകയും ചെയ്യും.
                      </p>
                    </div>
                  ) : isExpired ? (
                    <div className="rounded-2xl px-4 py-3 bg-rose-50 border border-rose-300 text-rose-950 flex items-center gap-2.5">
                      <AlertTriangle className="w-4 h-4 shrink-0 text-rose-700" />
                      <p className="text-xs sm:text-sm font-bold leading-relaxed flex-1">
                        അംഗത്വ കാലാവധി കഴിഞ്ഞു. ഫോം ഉപയോഗിക്കാനും കാർഡ് പുതുക്കാനും ₹100 അടയ്ക്കുക.
                      </p>
                      <Button
                        size="sm"
                        onClick={() => { setPrefilledMobile(user.mobile); setView('renewal'); }}
                        className="h-9 px-3 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-black shrink-0 cursor-pointer"
                      >
                        Renew ₹100
                      </Button>
                    </div>
                  ) : null}

                  {/* Membership ID card (opened from the header tile) */}
                  {showIdCard && (
                    <div id="member-id-card-section" className="w-full flex flex-col items-center gap-3 scroll-mt-4">
                      <div className={(!isStaffUser && user.status !== 'active' && user.status !== 'offline') ? 'relative group w-full flex justify-center' : 'w-full flex justify-center'}>
                        <MembershipCard
                          member={user}
                          showCelebration={showCelebration}
                          onUpdatePhoto={handleUpdatePhoto}
                          onScreenshotModeChange={setIsScreenshotMode}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowIdCard(false)}
                        className="text-sm font-black text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                      >
                        കാർഡ് മറയ്ക്കുക ✕
                      </button>
                    </div>
                  )}

                  {/* 2. ORANGE CARD: Statement & Verification Form */}
                  <div className="rounded-2xl p-5 sm:p-6 text-white shadow-lg" style={{ backgroundColor: '#C2410C' }}>
                    <div className="flex items-center justify-between gap-3">
                      <h3 className="text-base sm:text-lg font-black leading-snug">സ്റ്റേറ്റ്മെന്റ് &amp; വെരിഫിക്കേഷൻ ഫോം</h3>
                      <span className="shrink-0 text-sm font-black px-3 py-1 rounded-full bg-white/25 border border-white/40">
                        {shownCount} / {MAX_FORMS}
                      </span>
                    </div>

                    {formLocked ? (
                      <p className="mt-4 rounded-xl bg-white/20 p-3 text-xs sm:text-sm font-bold leading-relaxed">
                        അംഗത്വം ആക്റ്റീവ് ആയ ശേഷം ഫോം പൂരിപ്പിക്കാം. സമർപ്പിച്ച ഫോമുകൾ താഴെ കാണാം.
                      </p>
                    ) : (
                      <button
                        type="button"
                        onClick={openStatementForm}
                        className="mt-4 w-full min-h-[60px] rounded-2xl px-4 py-3.5 font-black text-sm sm:text-base text-white flex items-center justify-center gap-2 text-center leading-snug shadow-md hover:brightness-125 active:scale-[0.99] transition-all cursor-pointer"
                        style={{ backgroundColor: '#142039' }}
                      >
                        <FileText className="w-5 h-5 shrink-0" /> പുതിയ ഫോം / കുടുംബാംഗങ്ങളുടെ ഫോം പൂരിപ്പിക്കുക
                      </button>
                    )}
                    {formCount > 0 && (
                      <button
                        type="button"
                        onClick={handleViewAllClaims}
                        className="mt-2.5 w-full min-h-[52px] rounded-2xl px-4 py-3 font-black text-sm sm:text-base bg-white text-[#9A3412] flex items-center justify-center gap-2 text-center leading-snug shadow-sm hover:bg-orange-50 active:scale-[0.99] transition-all cursor-pointer"
                      >
                        <Eye className="w-5 h-5 shrink-0" /> ഫോം കാണുക
                      </button>
                    )}

                    {orgSettings.verificationVideoUrl && (
                      formCount === 0 || showFormVideo ? (
                        <div className="mt-4 space-y-2">
                          <p className="text-xs sm:text-sm font-black leading-relaxed">
                            ആദ്യം ഈ വീഡിയോ കാണുക; ശേഷം ഫോം പൂരിപ്പിക്കുക.
                          </p>
                          <YouTubeVideoCard
                            url={orgSettings.verificationVideoUrl}
                            title={orgSettings.verificationVideoTitle || 'സ്റ്റേറ്റ്മെന്റ് & വെരിഫിക്കേഷൻ ഫോം എങ്ങനെ പൂരിപ്പിക്കാം?'}
                            description="സ്റ്റേറ്റ്മെന്റ് & വെരിഫിക്കേഷൻ ഫോം പൂരിപ്പിക്കുന്ന വിധം മനസ്സിലാക്കാൻ വീഡിയോ കാണുക."
                            buttonLabel="വീഡിയോ കാണുക / Watch Video"
                            compact
                            className="border-white/15 bg-white/95"
                          />
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setShowFormVideo(true)}
                          className="mt-3 text-xs sm:text-sm font-black underline underline-offset-4 cursor-pointer"
                        >
                          ▶ ഫോം പൂരിപ്പിക്കുന്ന വിധം – വീഡിയോ
                        </button>
                      )
                    )}

                    {formCount > 0 && (
                      <>
                        <div className="grid grid-cols-2 gap-3 mt-4">
                          <div className="rounded-xl p-3 bg-black/25 border border-white/25">
                            <p className="text-xs font-bold leading-snug">ആകെ ബാക്കി തുക (അംഗം രേഖപ്പെടുത്തിയത്)</p>
                            <p className="text-lg sm:text-xl font-black font-mono mt-1">{inr(totalPendingSum)}</p>
                          </div>
                          <div className="rounded-xl p-3 bg-black/25 border border-white/25">
                            <p className="text-xs font-bold leading-snug">കമ്പനി രേഖ പ്രകാരം</p>
                            {hasCompanyVerification ? (
                              <p className="text-lg sm:text-xl font-black font-mono mt-1">{inr(companyBalanceSum)}</p>
                            ) : (
                              <p className="text-sm font-black mt-1.5">പരിശോധന ബാക്കി</p>
                            )}
                          </div>
                        </div>



                        <button
                          type="button"
                          onClick={() => setShowFormBreakdown(!showFormBreakdown)}
                          className="mt-3 w-full text-sm font-black flex items-center justify-center gap-1 cursor-pointer hover:underline underline-offset-4"
                        >
                          {showFormBreakdown ? 'വിശദാംശങ്ങൾ മറയ്ക്കുക ▲' : 'വിശദമായി കാണുക ▼'}
                        </button>
                        {showFormBreakdown && (
                          <div className="mt-3 rounded-xl bg-white text-slate-900 p-3 space-y-2">
                            {sortedClaims.map((claim: any, idx: number) => (
                              <div key={claim.id || idx} className="rounded-lg border border-slate-200 p-2.5">
                                <p className="text-sm font-black truncate">{relMlOf(claim)} • {claimNameOf(claim, idx)}</p>
                                <div className="grid grid-cols-3 gap-2 mt-1.5 text-xs">
                                  <div><span className="block font-bold text-slate-500">നൽകിയ തുക</span><span className="font-mono font-black">{inr(claim.totalPaid)}</span></div>
                                  <div><span className="block font-bold text-slate-500">ലഭിച്ച തുക</span><span className="font-mono font-black text-emerald-700">{inr(claim.totalReceived)}</span></div>
                                  <div><span className="block font-bold text-slate-500">ബാക്കി തുക</span><span className="font-mono font-black text-[#B45F06]">{inr(claim.totalPending)}</span></div>
                                </div>
                                {claim.companyVerification && (
                                  <p className="text-xs font-bold text-emerald-800 mt-1.5">കമ്പനി രേഖ പ്രകാരം ബാക്കി: <span className="font-mono">{inr(claim.companyVerification.finalNetBalance)}</span></p>
                                )}
                              </div>
                            ))}
                            <div className="rounded-lg bg-slate-100 p-2.5 grid grid-cols-3 gap-2 text-xs">
                              <div><span className="block font-bold text-slate-600">ആകെ നൽകിയത്</span><span className="font-mono font-black">{inr(totalPaidSum)}</span></div>
                              <div><span className="block font-bold text-slate-600">ആകെ ലഭിച്ചത്</span><span className="font-mono font-black text-emerald-700">{inr(totalReceivedSum)}</span></div>
                              <div><span className="block font-bold text-slate-600">ആകെ ബാക്കി</span><span className="font-mono font-black text-[#B45F06]">{inr(totalPendingSum)}</span></div>
                            </div>
                            <p className="text-xs font-bold text-slate-500 leading-relaxed">
                              ✓ അംഗം രേഖപ്പെടുത്തിയ തുക. കമ്പനി പരിശോധനയ്ക്ക് ശേഷം ശരിയായ തുക ഇവിടെ കാണിക്കും.
                            </p>
                          </div>
                        )}
                      </>
                    )}
                  </div>

                  {/* 3. TEAL CARD: Family members' forms */}
                  <div className="rounded-2xl p-5 sm:p-6 text-white shadow-lg" style={{ backgroundColor: '#0F5E6E' }}>
                    <div className="flex items-center gap-2.5 mb-3">
                      <Users className="w-5 h-5 shrink-0" />
                      <h3 className="text-base sm:text-lg font-black">കുടുംബാംഗങ്ങളുടെ ഫോമുകൾ</h3>
                    </div>
                    <div className="space-y-2">
                      {sortedClaims.map((claim: any, idx: number) => {
                        const rowKey = String(claim.id || `${claim.relation || 'form'}-${idx}`);
                        const isOpen = openFormMenuKey === rowKey;
                        const name = claimNameOf(claim, idx);
                        return (
                          <div key={rowKey} className="rounded-xl bg-white/10 border border-white/15">
                            <div className="flex items-center gap-2.5 p-3">
                              <CheckCircle2 className="w-5 h-5 text-emerald-300 shrink-0" />
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-black truncate">{relMlOf(claim)} • {name}</p>
                                <p className="text-xs font-bold text-teal-100">ബാക്കി {inr(claim.totalPending)}</p>
                              </div>
                              <button
                                type="button"
                                onClick={() => setOpenFormMenuKey(isOpen ? null : rowKey)}
                                className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 cursor-pointer transition-colors ${isOpen ? 'bg-white text-[#0F5E6E]' : 'hover:bg-white/15'}`}
                                aria-label="ഓപ്ഷനുകൾ"
                              >
                                <MoreVertical className="w-5 h-5" />
                              </button>
                            </div>
                            {isOpen && (
                              <div className="grid grid-cols-5 gap-1.5 px-3 pb-3">
                                <button type="button" onClick={() => { setOpenFormMenuKey(null); setSerialCards([serialCardFromClaim(claim, relMlOf(claim), user.membershipId)].filter(c => c.serial)); }} className="h-10 rounded-lg bg-amber-300 text-[#0F5E6E] text-[11px] font-black flex flex-col items-center justify-center cursor-pointer" title={`സീരിയൽ കാർഡ് - ${name}`}>
                                  <Eye className="w-4 h-4" />സീരിയൽ
                                </button>
                                <button type="button" onClick={() => { setOpenFormMenuKey(null); handleViewSingleClaim(claim); }} className="h-10 rounded-lg bg-white text-[#0F5E6E] text-xs font-black flex flex-col items-center justify-center cursor-pointer" title={`കാണുക - ${name}`}>
                                  <Eye className="w-4 h-4" />കാണുക
                                </button>
                                <button type="button" onClick={() => { setOpenFormMenuKey(null); handlePrintSingleClaim(claim); }} className="h-10 rounded-lg bg-white text-[#0F5E6E] text-xs font-black flex flex-col items-center justify-center cursor-pointer" title={`Print - ${name}`}>
                                  <Printer className="w-4 h-4" />Print
                                </button>
                                <button type="button" onClick={() => { setOpenFormMenuKey(null); handleDownloadSingleClaimPdf(claim); }} className="h-10 rounded-lg bg-white text-[#0F5E6E] text-xs font-black flex flex-col items-center justify-center cursor-pointer" title={`PDF - ${name}`}>
                                  <Download className="w-4 h-4" />PDF
                                </button>
                                <button type="button" onClick={() => { setOpenFormMenuKey(null); openStatementForm(); }} className="h-10 rounded-lg bg-white text-[#0F5E6E] text-xs font-black flex flex-col items-center justify-center cursor-pointer" title={`തിരുത്തുക - ${name}`}>
                                  <Pencil className="w-4 h-4" />തിരുത്തുക
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}

                      {formCount === 0 && (
                        <p className="text-xs sm:text-sm font-bold text-teal-100 leading-relaxed">
                          കുടുംബത്തിലെ 7 അംഗങ്ങളുടെ വരെ സ്റ്റേറ്റ്മെന്റ് ഓരോരുത്തർക്കും പ്രത്യേകം സമർപ്പിക്കാം.
                        </p>
                      )}

                      {remainingForms > 0 && (
                        <button
                          type="button"
                          onClick={openStatementForm}
                          className="w-full rounded-xl border-2 border-dashed border-white/40 p-3 text-sm font-black flex items-center justify-center gap-2 hover:bg-white/10 transition-colors cursor-pointer text-center"
                        >
                          <Plus className="w-4 h-4 shrink-0" />
                          പുതിയ ഫോം / കുടുംബാംഗങ്ങളുടെ ഫോം പൂരിപ്പിക്കുക ({remainingForms} ബാക്കി)
                        </button>
                      )}
                      {formCount > 0 && (
                        <p className="text-xs font-bold text-teal-100 pt-1">
                          ✓ ഈ ഫോം തന്നെയാണ് HCRS രേഖകളിലും കമ്പനി പരിശോധനയ്ക്കും ഉപയോഗിക്കുന്നത്.
                        </p>
                      )}
                    </div>
                  </div>

                  {/* 4. PURPLE CARD: Renewal & receipts */}
                  <div className="rounded-2xl p-5 sm:p-6 text-white shadow-lg" style={{ backgroundColor: '#3C3489' }}>
                    <div className="flex items-center gap-2.5 mb-3">
                      <Receipt className="w-5 h-5 shrink-0" />
                      <h3 className="text-base sm:text-lg font-black">Renewal &amp; രസീതുകൾ</h3>
                    </div>
                    {!isStaffUser && (
                      <div className="rounded-xl p-3.5 flex items-center gap-3" style={{ backgroundColor: '#534AB7' }}>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold" style={{ color: '#CECBF6' }}>അടുത്ത renewal</p>
                          <p className="text-sm sm:text-base font-black font-mono">
                            {isLifeMember ? 'ആജീവനാന്ത അംഗത്വം' : `${expiryText} • ₹100`}
                          </p>
                          {!isLifeMember && !canRenew && (
                            <p className="text-xs font-bold mt-0.5" style={{ color: '#CECBF6' }}>
                              {user.renewalPending ? 'പുതുക്കൽ പരിശോധനയിൽ' : 'കാലാവധി അടുക്കുമ്പോൾ മാത്രം'}
                            </p>
                          )}
                        </div>
                        {!isLifeMember && (
                          <button
                            type="button"
                            disabled={!canRenew}
                            onClick={() => { if (!canRenew) return; setPrefilledMobile(user.mobile); setView('renewal'); }}
                            className={`h-10 px-4 rounded-xl text-sm font-black shrink-0 transition-all ${canRenew ? 'bg-white text-[#3C3489] hover:bg-slate-100 cursor-pointer shadow-sm' : 'bg-white/15 text-white/60 cursor-not-allowed'}`}
                          >
                            Renew
                          </button>
                        )}
                      </div>
                    )}
                    <div className="mt-3">
                      <PaymentReceipts user={user} variant="compact" />
                    </div>
                  </div>

                  {/* 5. BOTTOM TILES: District helpdesk + account */}
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={openDistrictHelpdesk}
                      className="rounded-2xl p-4 bg-white text-slate-900 border border-slate-200 shadow-sm flex flex-col items-start gap-1.5 hover:bg-slate-50 active:scale-[0.99] transition-all cursor-pointer text-left"
                    >
                      <MessageCircle className="w-6 h-6 text-emerald-600" />
                      <span className="text-sm font-black leading-snug">ജില്ലാ ഹെൽപ്‌ഡെസ്ക് (WhatsApp)</span>
                      <span className="text-xs font-bold text-slate-500">{distInfo.name}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setIsEditingProfile(true)}
                      className="rounded-2xl p-4 bg-white text-slate-900 border border-slate-200 shadow-sm flex flex-col items-start gap-1.5 hover:bg-slate-50 active:scale-[0.99] transition-all cursor-pointer text-left"
                    >
                      <Pencil className="w-6 h-6 text-[#142039]" />
                      <span className="text-sm font-black leading-snug">പ്രൊഫൈൽ എഡിറ്റ് ചെയ്യുക</span>
                      <span className="text-xs font-bold text-slate-500">പാസ്‌വേഡ് മാറ്റാനും</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleLogout}
                      className="col-span-2 rounded-2xl p-4 bg-rose-600 text-white border border-rose-600 shadow-sm flex items-center justify-center gap-2 hover:bg-rose-700 active:scale-[0.99] transition-all cursor-pointer"
                    >
                      <LogOut className="w-5 h-5" />
                      <span className="text-sm font-black">Logout</span>
                    </button>
                  </div>
                  {isStaffUser && (
                    <Button
                      onClick={() => setView(user.role === 'operator' ? 'operator' : 'admin')}
                      className="w-full h-12 rounded-xl font-black bg-[#0054A6] hover:bg-[#004ca0] text-white text-sm cursor-pointer"
                    >
                      Open Dashboard
                    </Button>
                  )}
                </div>
              );
            })()
          )}

          {/* Claim Form Live Preview Modal */}
          {isPreviewingClaim && user && userSubmittedClaims.length > 0 && (() => {
            const isSingle = previewModalClaimIndex >= 0 && previewModalClaimIndex < userSubmittedClaims.length;
            const activeClaim = isSingle ? userSubmittedClaims[previewModalClaimIndex] : null;
            const isSelf = !activeClaim?.relation || activeClaim?.relation === 'Self';
            const claimantName = isSingle
              ? (activeClaim.userName || activeClaim.claimantName || activeClaim.name || activeClaim.spouseName || activeClaim.parentName || activeClaim.childName || (isSelf ? user.name : '') || 'അംഗം')
              : user.name;
            const relBadge = isSingle
              ? (activeClaim.relation === 'Self' ? 'Self (സ്വന്തം)' :
                 activeClaim.relation === 'Wife' ? 'Wife (ഭാര്യ)' :
                 activeClaim.relation === 'Husband' ? 'Husband (ഭർത്താവ്)' :
                 activeClaim.relation === 'Father' ? 'Father (പിതാവ്)' :
                 activeClaim.relation === 'Mother' ? 'Mother (മാതാവ്)' :
                 isChildRelation(activeClaim.relation) ? relationLabelOf(activeClaim) : (activeClaim.relation || 'അംഗം'))
              : `All Family Members (${userSubmittedClaims.length})`;

            return (
              <div className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex flex-col items-center justify-center p-2 sm:p-4">
                <div className="bg-white dark:bg-slate-900 w-full max-w-5xl h-[94vh] rounded-2xl shadow-2xl flex flex-col overflow-hidden border border-slate-200 dark:border-slate-800">
                  {/* Modal Header */}
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between px-3 sm:px-6 py-3 sm:py-3.5 bg-slate-900 text-white border-b border-slate-800 shrink-0 gap-2 sm:gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-blue-600/30 flex items-center justify-center text-blue-400 shrink-0">
                        <FileText className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-xs sm:text-sm font-black uppercase tracking-tight text-white flex items-center gap-1.5 sm:gap-2 truncate">
                          <span className="truncate">{isSingle ? claimantName : 'സ്റ്റേറ്റ്മെന്റ് & വെരിഫിക്കേഷൻ ഫോം'}</span>
                          <Badge className="bg-blue-600 text-white text-[9px] font-bold px-2 py-0.5 uppercase shrink-0">
                            {isSingle ? '1 പേജ് (Single A4)' : `${userSubmittedClaims.length} പേജുകൾ (Combo)`}
                          </Badge>
                          {isSingle && (
                            <Badge className="bg-indigo-600/80 text-white text-[9px] font-bold px-2 py-0.5 uppercase shrink-0">
                              {relBadge}
                            </Badge>
                          )}
                        </h3>
                        <p className="text-[10px] text-slate-400 font-semibold truncate">
                          {isSingle ? `Individual Official A4 Record • Token: ${activeClaim?.tokenNo || activeClaim?.serialNo || 'N/A'}` : `Official Family Record • ${user.name}`}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center justify-end gap-1.5 sm:gap-2">
                      <Button
                        size="sm"
                        onClick={() => {
                          if (isSingle && activeClaim) {
                            printCourtClaimReport(activeClaim, user);
                          } else {
                            printCourtComboReport(user, userSubmittedClaims);
                          }
                        }}
                        className="h-8 sm:h-9 px-2.5 sm:px-3.5 bg-blue-600 hover:bg-blue-700 text-white text-[11px] sm:text-xs font-black uppercase tracking-wider rounded-xl flex items-center gap-1.5 cursor-pointer shadow-sm"
                        title={isSingle ? `Print ${claimantName} A4` : `Print All Family Members (${userSubmittedClaims.length} Pages)`}
                      >
                        <Printer className="w-3.5 h-3.5" />
                        <span>{isSingle ? 'പ്രിന്റ് A4' : `പ്രിന്റ് (${userSubmittedClaims.length}P)`}</span>
                      </Button>
                      <Button
                        size="sm"
                        onClick={() => {
                          if (isSingle && activeClaim) {
                            downloadCourtClaimPdf(activeClaim, user);
                          } else {
                            downloadCourtComboPdf(user, userSubmittedClaims);
                          }
                        }}
                        className="h-8 sm:h-9 px-2.5 sm:px-3.5 bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] sm:text-xs font-black uppercase tracking-wider rounded-xl flex items-center gap-1.5 cursor-pointer shadow-sm border border-emerald-500"
                        title={isSingle ? `Download ${claimantName} PDF` : `Download All Family Members PDF (${userSubmittedClaims.length} Pages)`}
                      >
                        <Download className="w-3.5 h-3.5 text-white" />
                        <span className="text-white font-black">{isSingle ? 'ഡൗൺലോഡ് PDF' : `ഡൗൺലോഡ് (${userSubmittedClaims.length}P)`}</span>
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setIsPreviewingClaim(false)}
                        className="h-8 sm:h-9 px-2.5 sm:px-3 text-slate-400 hover:text-white hover:bg-slate-800 text-sm font-black rounded-xl cursor-pointer"
                      >
                        ✕
                      </Button>
                    </div>
                  </div>

                  {/* Navigation Switcher inside Modal if multiple claims */}
                  {userSubmittedClaims.length > 1 && (
                    <div className="px-3 sm:px-6 py-2 bg-slate-800 border-b border-slate-700 flex items-center gap-2 overflow-x-auto shrink-0">
                      <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider shrink-0 mr-1">
                        ഫോം തിരഞ്ഞെടുക്കുക:
                      </span>
                      {userSubmittedClaims.map((claimItem, cIdx) => {
                        const isClaimSelf = !claimItem.relation || claimItem.relation === 'Self';
                        const cName = claimItem.userName || claimItem.claimantName || claimItem.name || claimItem.spouseName || claimItem.parentName || claimItem.childName || (isClaimSelf ? user.name : '') || `അംഗം ${cIdx + 1}`;
                        const cRel = claimItem.relation === 'Self' ? 'Self' :
                          claimItem.relation === 'Wife' ? 'Wife' :
                          claimItem.relation === 'Husband' ? 'Husband' :
                          claimItem.relation === 'Father' ? 'Father' :
                          claimItem.relation === 'Mother' ? 'Mother' :
                          isChildRelation(claimItem.relation) ? relationLabelOf(claimItem, 'en') : (claimItem.relation || 'Member');
                        const isSelected = previewModalClaimIndex === cIdx;
                        return (
                          <button
                            key={claimItem.id || cIdx}
                            type="button"
                            onClick={() => {
                              setPreviewModalClaimIndex(cIdx);
                              setSelectedCardClaimTab(cIdx);
                            }}
                            className={`px-2.5 py-1 text-xs font-black rounded-lg transition-all flex items-center gap-1.5 shrink-0 whitespace-nowrap cursor-pointer ${
                              isSelected
                                ? 'bg-blue-600 text-white shadow-sm'
                                : 'bg-slate-700/60 text-slate-300 hover:bg-slate-700 hover:text-white'
                            }`}
                          >
                            <span>{cIdx + 1}. {cName} ({cRel})</span>
                            <span className="text-[9px] opacity-75 font-semibold">1P</span>
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewModalClaimIndex(-1);
                          setSelectedCardClaimTab(-1);
                        }}
                        className={`px-2.5 py-1 text-xs font-black rounded-lg transition-all flex items-center gap-1.5 shrink-0 whitespace-nowrap cursor-pointer ml-auto ${
                          previewModalClaimIndex === -1
                            ? 'bg-amber-600 text-white shadow-sm'
                            : 'bg-slate-700/40 text-slate-400 hover:bg-slate-700 hover:text-white'
                        }`}
                      >
                        <Users className="w-3 h-3" />
                        <span>എല്ലാ അംഗങ്ങളും ({userSubmittedClaims.length}P)</span>
                      </button>
                    </div>
                  )}

                  {/* Preview Content (Rendered Iframe displaying the exact court statement) */}
                  <div className="flex-1 bg-slate-100 dark:bg-slate-950 p-2 sm:p-4 overflow-hidden">
                    <iframe
                      key={`preview-frame-${previewModalClaimIndex}`}
                      srcDoc={
                        isSingle && activeClaim
                          ? getSingleCourtClaimHtml(user, activeClaim, 1, 1)
                          : getCourtComboHtml(user, userSubmittedClaims)
                      }
                      title="Consignment Advance Statement Preview"
                      className="w-full h-full rounded-xl border border-slate-300 dark:border-slate-800 bg-white shadow-inner"
                    />
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {view === 'support' && user && (
        <div className="animate-in fade-in slide-in-from-bottom-4 duration-700 bg-slate-50 min-h-screen w-full max-w-full overflow-x-hidden">
          {user.status === 'pending' ? (
            <div className="min-h-screen py-6 px-4 flex items-center justify-center">
              <div className="w-full max-w-md mx-auto">
                <div className="relative bg-white border-2 border-amber-300 p-6 sm:p-8 rounded-[36px] shadow-premium overflow-hidden before:content-[''] before:absolute before:inset-x-0 before:top-0 before:h-1.5 before:bg-gradient-to-r before:from-amber-500 before:via-yellow-400 before:to-amber-600 space-y-5 text-center">
                  <div className="h-16 w-16 rounded-2xl bg-amber-50 border-2 border-amber-300 flex items-center justify-center text-amber-600 shadow-sm mx-auto animate-bounce">
                    <Clock className="w-8 h-8 animate-pulse" />
                  </div>
                  
                  <div>
                    <h2 className="text-xl sm:text-2xl font-black text-slate-900 uppercase tracking-tight leading-tight">
                      അംഗത്വ അപ്പ്രൂവലിനായി കാത്തിരിക്കുന്നു!
                    </h2>
                    <p className="text-xs font-black tracking-widest text-amber-700 uppercase mt-1.5">
                      MEMBERSHIP PENDING APPROVAL
                    </p>
                  </div>

                  <div className="bg-amber-50 border-2 border-amber-200 p-4 sm:p-5 rounded-2xl text-slate-900 font-bold text-xs sm:text-sm leading-relaxed text-left space-y-2">
                    <p className="text-amber-950">
                      പ്രിയ അംഗമേ, താങ്കളുടെ പുതിയ അംഗത്വം അഡ്മിൻ വെരിഫൈ ചെയ്ത് അപ്പ്രൂവ് ചെയ്യേണ്ടതുണ്ട്.
                    </p>
                    <p className="text-slate-800 font-medium">
                      അപ്പ്രൂവ് ചെയ്തതിന് ശേഷം മാത്രമേ <strong className="text-slate-950 font-black">സ്റ്റേറ്റ്മെന്റ് & വെരിഫിക്കേഷൻ ഫോം ലഭ്യമാകൂ.</strong>
                    </p>
                  </div>

                  <div className="w-full pt-2">
                    <Button 
                      variant="outline"
                      onClick={() => setView('card')}
                      className="w-full h-11 rounded-2xl border-2 border-slate-300 text-xs uppercase text-slate-750 font-black hover:bg-slate-100 cursor-pointer bg-white"
                    >
                      തിരികെ ഐഡി കാർഡിലേക്ക് (Back to Card)
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          ) : isExpired ? (
            <div className="min-h-screen py-6 px-4 flex items-center justify-center">
              <div className="w-full max-w-md mx-auto">
                <div className="relative bg-white border-2 border-rose-300 p-6 sm:p-8 rounded-[36px] shadow-premium overflow-hidden before:content-[''] before:absolute before:inset-x-0 before:top-0 before:h-1.5 before:bg-gradient-to-r before:from-rose-600 before:via-amber-500 before:to-rose-600 space-y-5 text-center">
                  <div className="h-16 w-16 rounded-2xl bg-rose-50 border-2 border-rose-300 flex items-center justify-center text-rose-600 shadow-sm mx-auto animate-bounce">
                    <ShieldAlert className="w-8 h-8" />
                  </div>
                  
                  <div>
                    <h2 className="text-xl sm:text-2xl font-black text-slate-900 uppercase tracking-tight leading-tight">
                      വിവര രജിസ്ട്രി ബ്ലോക്ക് ചെയ്തിരിക്കുന്നു!
                    </h2>
                    <p className="text-xs font-black tracking-widest text-rose-700 uppercase mt-1.5">
                      ACCESS BLOCKED / RENEWAL REQUIRED
                    </p>
                  </div>

                  <div className="bg-rose-50 border-2 border-rose-200 p-4 sm:p-5 rounded-2xl text-slate-900 font-bold text-xs sm:text-sm leading-relaxed text-left space-y-2">
                    <p className="text-rose-950">
                      പ്രിയ അംഗമേ, താങ്കളുടെ പ്ലാൻ കാലാവധി കഴിഞ്ഞിരിക്കുകയാണ്.
                    </p>
                    <p className="text-slate-800 font-medium">
                      സപ്പോർട്ട് വിവരങ്ങൾ നൽകുന്നതിനുള്ള <strong className="text-slate-950 font-black">സ്റ്റേറ്റ്മെന്റ് & വെരിഫിക്കേഷൻ ഫോം ലഭിക്കുന്നതിനായി താങ്കളുടെ മെമ്പർഷിപ്പ് പുതുക്കുക.</strong>
                    </p>
                  </div>

                  <div className="w-full pt-2 space-y-3">
                    <Button 
                      onClick={() => {
                        setPrefilledMobile(user.mobile);
                        setView('renewal');
                      }}
                      className="w-full h-13 rounded-2xl bg-gradient-to-r from-red-600 to-rose-700 hover:from-red-700 hover:to-rose-800 text-white font-black text-xs sm:text-sm uppercase shadow-lg shadow-rose-600/20 cursor-pointer"
                    >
                      അംഗത്വം പുതുക്കുക ₹100 (Renew Now)
                    </Button>
                    <Button 
                      variant="outline"
                      onClick={() => setView('card')}
                      className="w-full h-11 rounded-2xl border-2 border-slate-300 text-xs uppercase text-slate-700 font-black hover:bg-slate-100 cursor-pointer bg-white"
                    >
                      തിരികെ ഐഡി കാർഡിലേക്ക് (Back to Card)
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="w-full min-h-screen">
              <SupportClaimForm 
                user={user} 
                initialClaims={userSubmittedClaims}
                onClose={() => {
                  setClaimRefreshTrigger(prev => prev + 1);
                  setView('card');
                }}
                onBack={() => {
                  setClaimRefreshTrigger(prev => prev + 1);
                  setView('card');
                }} 
                onSubmitSuccess={(claims) => {
                  if (claims && Array.isArray(claims) && claims.length > 0) {
                    const shown = collapseDuplicateClaims(claims);
                    setUserSubmittedClaims(shown);
                    setSubmittedClaimsCount(shown.length);
                    setHasSubmittedClaim(true);
                  }
                  setClaimRefreshTrigger(prev => prev + 1);
                  setView('card');
                }}
              />
            </div>
          )}
        </div>
      )}

      {view === 'admin' && user && canOpenMainAdmin && (
        <div className="animate-in fade-in duration-700">
            <AdminDashboard 
              user={user}
              members={members} 
              onApprove={handleApprove} 
              onAddOffline={handleAddOffline} 
              onUpdate={handleUpdateMember}
              onDelete={handleDeleteMember}
              onResetPin={handleResetPin}
              onBulkResetAllPins={handleBulkResetAllPins}
              onUpdatePhoto={handleUpdatePhoto}
              onUpdateDistrictQuota={handleUpdateDistrictQuota}
              onSyncQuotas={handleSyncQuotas}
              districtQuotas={districtQuotas}
              districtQuotasUsed={districtQuotasUsed}
              handleLogout={handleLogout}
              onViewCard={() => setView('card')}
              onRefreshMembers={() => refreshMembersList(undefined, true)}
              isSyncingMembers={isSyncingDocs}
            />
        </div>
      )}

      {(view === 'operator' || (view === 'admin' && !canOpenMainAdmin)) && districtConsoleUser && showDistrictConsole && (
        <div className="animate-in fade-in duration-700">
          <OperatorDashboard 
            user={districtConsoleUser}
            members={members} 
            onAddMember={handleAddOffline} 
            onUpdate={handleUpdateMember}
            onDelete={handleDeleteMember}
            districtQuotas={districtQuotas}
            districtQuotasUsed={districtQuotasUsed}
            handleLogout={handleLogout}
            isDirectManual={isDirectManual}
            isSecondAdmin={SECOND_ADMINS.some(email => email.toLowerCase() === (user.email || '').toLowerCase())}
            onViewCard={() => setView('card')}
            onRefreshMembers={() => refreshMembersList(undefined, true)}
            isSyncingMembers={isSyncingDocs}
            onUpdatePhoto={handleUpdatePhoto}
          />
        </div>
      )}

      {!isScreenshotMode && view !== 'support' && <AiChatSupport />}
      {serialCards && <SerialCardModal cards={serialCards} onClose={() => setSerialCards(null)} />}
      <Toaster position="top-center" richColors theme="dark" />
    </div>
  );
}
