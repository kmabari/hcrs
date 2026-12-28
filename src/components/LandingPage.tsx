import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import QRCode from 'qrcode';
import { db } from '../lib/firebase';
import { collection, query, where, getDocs, limit } from 'firebase/firestore';
import { subscribeToCommitteeMembers, CommitteeMember } from '../lib/cms';
import { DISTRICTS } from '../constants';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { 
  ShieldCheck, 
  ChevronRight, 
  ChevronLeft,
  Check, 
  Copy,
  Share2,
  QrCode,
  Zap,
  UserPlus, 
  RefreshCw,  
  ArrowLeft, 
  Info, 
  Target, 
  Eye, 
  MapPin, 
  Phone, 
  Mail, 
  Globe, 
  LayoutGrid, 
  AlertTriangle,
  AlertCircle,
  Megaphone,
  Image as ImageIcon,
  Users,
  HeartHandshake,
  Scale,
  Shield,
  Award,
  Heart,
  Briefcase,
  Activity,
  Building2,
  CalendarRange,
  Sparkles,
  Gavel,
  BadgeAlert,
  IdCard,
  Coins,
  Compass,
  Network,
  UserCheck,
  Pause,
  Play,
  LogIn,
  EyeOff,
  Lock,
  Layers,
  FileSpreadsheet
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { subscribeToOrgSettings, OrgSettings, defaultSettings, subscribeToGallery, GalleryItem, Announcement, subscribeToJanamailConfig, JanamailConfig } from '@/src/lib/cms';
import { STATIC_GALLERY_IMAGES } from '../constants';
import { cn } from '@/lib/utils';
import Logo from '../Logo';
import { useI18n } from '../lib/i18n';
import LanguageSwitcher from './LanguageSwitcher';
import { InfinityBorderCard } from './InfinityBorderCard';
import { InfinityBorderButton } from './InfinityBorderButton';
import { normalizeImageUrl, getProxiedImageUrl } from '../lib/imageUrlUtils';
import YouTubeVideoCard from './YouTubeVideoCard';

export function extractDirectImageUrl(url: string | undefined): string {
  return normalizeImageUrl(url);
}

interface LandingPageProps {
  announcements?: Announcement[];
  onAccept: () => void;
  onRenew: () => void;
  onLoginClick: () => void;
  onGoogleLogin?: () => void;
  onGalleryClick: () => void;
  onRenewWithMobile?: (mobile: string) => void;
  onRegisterWithMobile?: (mobile: string) => void;
  onLoginDirect?: (mobile: string, pin: string) => Promise<{ success: boolean; error?: string } | boolean>;
  onJanamailClick?: () => void;
  onELedgerClick?: () => void;
}

export default function LandingPage({ 
  announcements = [],
  onAccept, 
  onRenew, 
  onLoginClick, 
  onGoogleLogin,
  onGalleryClick, 
  onRenewWithMobile, 
  onRegisterWithMobile, 
  onLoginDirect,
  onJanamailClick,
  onELedgerClick
}: LandingPageProps) {
  const [stage, setStage] = useState<'landing' | 'guidelines' | 'claim_check' | 'privacy' | 'terms' | 'refund' | 'contact'>('landing');
  const { t, lang } = useI18n();
  const [agreed, setAgreed] = useState(false);
  const [settings, setSettings] = useState<OrgSettings>(defaultSettings);
  const [gallery, setGallery] = useState<GalleryItem[]>([]);
  const [isScrolled, setIsScrolled] = useState(false);
  const [currentAnnounceIndex, setCurrentAnnounceIndex] = useState(0);
  const [isAutoPlaying, setIsAutoPlaying] = useState(true);
  const [userInteracted, setUserInteracted] = useState(false);
  const [committeeMembers, setCommitteeMembers] = useState<CommitteeMember[]>([]);
  const [activeCommTab, setActiveCommTab] = useState<'state' | 'district' | 'mandalam'>('state');
  const [selectedCommDistrict, setSelectedCommDistrict] = useState<string>('MLP');
  const [janamailConfig, setJanamailConfig] = useState<JanamailConfig | null>(null);

  const [copiedLink, setCopiedLink] = useState(false);
  const qrCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const guidelinesStartRef = useRef<HTMLDivElement | null>(null);

  // The shared HCRS introduction remains above every stage. When New
  // Membership opens the guidelines stage, move directly to that actionable
  // card so the introduction/logo is not mistaken for a loading screen.
  useEffect(() => {
    if (stage !== 'guidelines') return;
    const showGuidelines = () => {
      guidelinesStartRef.current?.scrollIntoView({ behavior: 'auto', block: 'start' });
    };
    const frame = window.requestAnimationFrame(showGuidelines);
    const settledFrame = window.setTimeout(showGuidelines, 750);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(settledFrame);
    };
  }, [stage]);

  const campaignUrl = typeof window !== 'undefined'
    ? `${window.location.origin}/?view=janamail`
    : "https://hcrs.in/?view=janamail";

  useEffect(() => {
    if (qrCanvasRef.current) {
      QRCode.toCanvas(
        qrCanvasRef.current,
        campaignUrl,
        {
          width: 128,
          margin: 1,
          color: {
            dark: "#000000",
            light: "#ffffff",
          },
        },
        (error) => {
          if (error) console.error("Error drawing QR code on home page:", error);
        }
      );
    }
  }, [campaignUrl, qrCanvasRef.current]);

  const handleShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: "Operation Janamail - HCRS Kerala",
          text: "അധികാരികളിലേക്ക് ജനശബ്ദം എത്തിക്കുന്ന പൊതുപങ്കാളിത്ത ഇമെയിൽ ക്യാമ്പയിൻ. പങ്കെടുക്കൂ!",
          url: campaignUrl,
        });
      } catch (err) {
        console.warn("Share failed:", err);
      }
    } else {
      navigator.clipboard.writeText(campaignUrl);
      toast.success("ക്യാമ്പയിൻ ലിങ്ക് വിജയകരമായി കോപ്പി ചെയ്തു!");
    }
  };

  const handleCopyLink = () => {
    navigator.clipboard.writeText(campaignUrl);
    setCopiedLink(true);
    toast.success("ക്യാമ്പയിൻ ലിങ്ക് വിജയകരമായി കോപ്പി ചെയ്തു!");
    setTimeout(() => setCopiedLink(false), 2000);
  };

  useEffect(() => {
    const unsubJanamail = subscribeToJanamailConfig((conf) => {
      setJanamailConfig(conf);
    });
    return unsubJanamail;
  }, []);

  useEffect(() => {
    const unsub = subscribeToCommitteeMembers((data) => {
      setCommitteeMembers(data);
    });
    return unsub;
  }, []);

  // Compute active announcements globally in component scope
  const activeAnnouncementsList = (() => {
    const list = announcements ? [...announcements.filter(a => a.active !== false)] : [];
    if (settings?.announcementActive && (settings?.announcementText || settings?.announcementImageUrl || settings?.announcementTitle)) {
      list.unshift({
        id: 'legacy',
        title: settings?.announcementTitle || "ഇന്നത്തെ അപ്ഡേഷൻ",
        text: settings?.announcementText,
        caseDate: settings?.announcementCaseDate || "",
        caseNo: settings?.announcementCaseNo || "",
        caseName: settings?.announcementCaseName || "",
        court: settings?.announcementCourt || "",
        advocate: settings?.announcementAdvocate || "",
        judgeBench: settings?.announcementJudgeBench || "",
        imageUrl: settings?.announcementImageUrl || ""
      } as Announcement);
    }
    return list;
  })();

  // Autoplay rotation every 5 seconds (5000 ms)
  useEffect(() => {
    if (activeAnnouncementsList.length <= 1) return;
    if (!isAutoPlaying) return;

    const interval = setInterval(() => {
      setCurrentAnnounceIndex((prev) => (prev + 1) % activeAnnouncementsList.length);
    }, 5000);

    return () => clearInterval(interval);
  }, [activeAnnouncementsList.length, isAutoPlaying]);

  // Resume autoplaying after 12 seconds of no physical interaction
  useEffect(() => {
    if (!userInteracted) return;

    const timer = setTimeout(() => {
      setIsAutoPlaying(true);
      setUserInteracted(false);
    }, 12000);

    return () => clearTimeout(timer);
  }, [userInteracted, currentAnnounceIndex]);

  // States for claim lookup system
  const [claimMobile, setClaimMobile] = useState('');
  const [claimPin, setClaimPin] = useState('');
  const [claimPinError, setClaimPinError] = useState<string | null>(null);
  const [checkingClaim, setCheckingClaim] = useState(false);
  const [loggingInClaim, setLoggingInClaim] = useState(false);
  const [claimResult, setClaimResult] = useState<'found' | 'not_found' | 'registered' | null>(null);
  const [claimUserStatus, setClaimUserStatus] = useState<'active' | 'pending' | 'renewal_pending' | 'expired'>('active');
  const [userHasSubmittedClaim, setUserHasSubmittedClaim] = useState(false);

  // States for Quick Member Direct Sign-In on Home Page
  const [quickLoginMobile, setQuickLoginMobile] = useState('');
  const [quickLoginPin, setQuickLoginPin] = useState('');
  const [showQuickPin, setShowQuickPin] = useState(false);
  const [isQuickLoggingIn, setIsQuickLoggingIn] = useState(false);
  const [quickLoginError, setQuickLoginError] = useState<string | null>(null);

  const handleQuickLoginSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const cleanMobile = quickLoginMobile.trim().replace(/\D/g, '');
    if (!cleanMobile || cleanMobile.length < 10) {
      const errMsg = t('quick_login_err_mobile', 'Please enter a valid 10-digit mobile number.');
      setQuickLoginError(errMsg);
      toast.error(errMsg);
      return;
    }
    const pin = quickLoginPin.trim() || '123456';
    setQuickLoginError(null);
    setIsQuickLoggingIn(true);
    try {
      if (onLoginDirect) {
        const res = await onLoginDirect(cleanMobile, pin);
        if (res && typeof res === 'object' && res.success === false) {
          setQuickLoginError(res.error || t('quick_login_err_failed', 'Sign in failed. Please verify your credentials.'));
        }
      } else {
        onLoginClick();
      }
    } catch (err: any) {
      console.error("Quick login error:", err);
      setQuickLoginError(err.message || t('quick_login_err_failed', 'Sign in failed. Please verify your credentials.'));
    } finally {
      setIsQuickLoggingIn(false);
    }
  };

  useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 40);
    };
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  useEffect(() => {
    const unsubSettings = subscribeToOrgSettings((data) => {
      setSettings(data);
    });
    const unsubGallery = subscribeToGallery((data) => {
      const cmsUrls = new Set(data.map(item => item.url));
      const filteredStatic = (STATIC_GALLERY_IMAGES as any[]).filter(item => !cmsUrls.has(item.url));
      setGallery([...filteredStatic, ...data] as GalleryItem[]);
    });
    return () => {
      unsubSettings();
      unsubGallery();
    };
  }, []);

  useEffect(() => {
    const handleHashChange = () => {
      const hash = window.location.hash;
      if (hash === '#privacy') {
        setStage('privacy');
        window.scrollTo({ top: 0 });
      } else if (hash === '#terms') {
        setStage('terms');
        window.scrollTo({ top: 0 });
      } else if (hash === '#refund') {
        setStage('refund');
        window.scrollTo({ top: 0 });
      } else if (hash === '#contact') {
        setStage('contact');
        window.scrollTo({ top: 0 });
      } else if (hash === '#guidelines') {
        setStage('guidelines');
        window.scrollTo({ top: 0 });
      } else if (hash === '#claim_check') {
        setStage('claim_check');
        window.scrollTo({ top: 0 });
      } else if (hash === '#' || hash === '#landing' || !hash) {
        setStage('landing');
      }
    };

    handleHashChange();
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [stage]);

  return (
    <div className="min-h-screen bg-transparent text-slate-900 font-sans selection:bg-[#1a2b5c]/10 relative overflow-x-hidden pb-12">
      {/* Subtle Ambient Backglows inspired by Reference #2's premium orange/blue gradient glow */}
      <div className="absolute top-0 left-1/4 w-[40rem] h-[35rem] bg-gradient-to-br from-[#1a2b5c]/5 to-transparent rounded-full blur-[100px] pointer-events-none -z-10 max-md:hidden" />
      <div className="absolute top-20 right-1/4 w-[35rem] h-[35rem] bg-gradient-to-br from-[#c9a227]/4 to-transparent rounded-full blur-[110px] pointer-events-none -z-10 max-md:hidden" />

      {/* Navigation Bar */}
      <nav 
        className="fixed top-0 left-0 right-0 z-50 bg-white/90 backdrop-blur-md border-b border-slate-100 shadow-premium px-1.5 xs:px-3 sm:px-6 md:px-8 py-1.5 sm:py-3 transition-all duration-300"
      >
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-1 sm:gap-4">
          <div 
            className="flex items-center gap-1 sm:gap-3 cursor-pointer group shrink-0 min-w-0" 
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
          >
            <div className="bg-white p-0.5 sm:p-1.5 rounded-lg sm:rounded-xl shadow-premium border border-slate-100 group-hover:scale-105 transition-all duration-300 shrink-0">
              <Logo size="sm" className="h-7 sm:h-11 md:h-12 w-auto" />
            </div>
            <div className="min-w-0">
              <h1 className="text-[10px] xs:text-xs sm:text-sm font-bold text-[#1a2b5c] uppercase tracking-wider leading-none font-heading whitespace-nowrap">HCRS Portal</h1>
              <p className="hidden xs:block text-[7px] sm:text-[10px] font-black text-[#c9a227] uppercase tracking-widest mt-0.5 sm:mt-1 whitespace-nowrap">Kerala Division</p>
            </div>
          </div>

          <div className="hidden lg:flex items-center gap-8 xl:gap-10">
            <button onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })} className="text-[11px] font-bold uppercase tracking-wider text-slate-600 hover:text-[#1a2b5c] transition-colors duration-200">
              {t('nav_home', 'Home')}
            </button>
            {janamailConfig?.active !== false && (
              <button onClick={() => document.getElementById('featured-campaign')?.scrollIntoView({ behavior: 'smooth' })} className="text-[11px] font-extrabold uppercase tracking-wider text-blue-600 hover:text-blue-850 transition-colors duration-200 flex items-center gap-1">
                <span>Janamail Campaign</span>
                <span className="bg-blue-100 text-blue-700 text-[9px] px-1.5 py-0.5 rounded-full font-bold animate-pulse">NEW</span>
              </button>
            )}
            <button 
              onClick={onELedgerClick} 
              className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-700 hover:text-emerald-900 transition-colors duration-200 flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 cursor-pointer shadow-xs"
              title="Authorized State Committee eLedger Portal (Restricted Access)"
            >
              <Lock className="w-3 h-3 text-emerald-600" />
              <span>eLedger</span>
              <span className="bg-emerald-200 text-emerald-800 text-[9px] px-1.5 py-0.2 rounded-full font-black">AUTH</span>
            </button>
            <button onClick={onGalleryClick} className="text-[11px] font-extrabold uppercase tracking-wider text-[#c9a227] hover:text-[#c9a227]/85 transition-colors duration-200 flex items-center gap-1.5">
              {t('nav_archives', 'Archives')}
              <span className="w-1.5 h-1.5 rounded-full bg-[#c9a227] animate-pulse" />
            </button>
            <button onClick={() => document.getElementById('contact-us')?.scrollIntoView({ behavior: 'smooth' })} className="text-[11px] font-bold uppercase tracking-wider text-slate-600 hover:text-[#1a2b5c] transition-colors duration-200">
              {t('nav_contact', 'Contact')}
            </button>
            <button 
              onClick={onGoogleLogin || onLoginClick} 
              className="text-[11px] font-extrabold uppercase tracking-wider text-amber-700 hover:text-[#1a2b5c] transition-colors duration-200 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200/80 hover:bg-amber-100"
              title="Admin Panel Google Login"
            >
              <ShieldCheck className="w-3.5 h-3.5 text-[#c9a227]" />
              <span>Admin Portal</span>
            </button>
          </div>

          <div className="flex items-center gap-1 sm:gap-2.5 md:gap-4 shrink-0">
            <button 
              onClick={onELedgerClick} 
              className="hidden md:inline-flex lg:hidden text-[10px] font-extrabold uppercase tracking-wider text-emerald-800 hover:text-emerald-950 items-center gap-1 px-2 py-1 rounded-full bg-emerald-50 border border-emerald-300 shadow-2xs cursor-pointer"
              title="HCRS eLedger - State Committee Portal"
            >
              <Lock className="w-3 h-3 text-emerald-600" />
              <span>eLedger</span>
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
            </button>
            <LanguageSwitcher />
            <Button 
              variant="outline" 
              onClick={onLoginClick}
              className="text-[8.5px] xs:text-[9px] sm:text-xs font-extrabold uppercase tracking-wider sm:tracking-widest text-[#1a2b5c] border sm:border-2 border-[#1a2b5c]/20 hover:border-[#1a2b5c]/40 hover:bg-[#1a2b5c]/5 rounded-full h-7 sm:h-10 px-1.5 xs:px-2.5 sm:px-5 md:px-6 transition-all duration-300 shadow-sm hover:shadow-md hover:scale-[1.02] active:scale-95 shrink-0 whitespace-nowrap"
            >
              {t('nav_sign_in', 'Sign In')}
            </Button>
            <Button 
              className="bg-[#1a2b5c] hover:bg-[#233875] text-white rounded-full px-2 xs:px-3 sm:px-5 md:px-6 h-7 sm:h-10 font-extrabold uppercase text-[8.5px] xs:text-[9px] sm:text-xs tracking-wider sm:tracking-widest shadow-sm hover:shadow-md transition-all border border-[#1a2b5c] hover:border-[#233875] hover:scale-[1.02] active:scale-95 duration-300 shrink-0 whitespace-nowrap"
              onClick={onRenew}
            >
              {t('nav_get_id_card', 'Get ID Card')}
            </Button>
          </div>
        </div>
      </nav>

      {/* Main Showcase / Hero Cover - Reference #2 White Card with Ambient Background Glow */}
      <div className="w-full max-w-6xl mx-auto pt-24 sm:pt-28 pb-6 sm:pb-8 px-3 sm:px-4 md:px-6">
        <motion.div
          initial={{ opacity: 0, y: 30 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, ease: "easeOut" }}
          className="relative bg-white border border-slate-200/80 rounded-2xl sm:rounded-3xl md:rounded-[32px] p-5 sm:p-10 md:p-16 overflow-hidden shadow-projected"
        >
          {/* Subtle grid mesh decoration */}
          <div className="absolute inset-0 opacity-[0.015] hidden md:block bg-[radial-gradient(#1a2b5c_1.5px,transparent_1.5px)] [background-size:20px_20px] pointer-events-none" />
          
          {/* Core Content */}
          <div className="relative flex flex-col items-center justify-center text-center w-full">
            
            {/* Top Registration Badge */}
            <motion.div
              initial={{ scale: 0.95, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ delay: 0.2 }}
              className="inline-flex items-center justify-center gap-2 bg-white border border-slate-200/80 px-3.5 sm:px-5 py-2 rounded-full shadow-sm mb-5 sm:mb-7 transition-all duration-300 hover:border-[#1a2b5c]/20 hover:shadow-md cursor-default mx-auto text-center"
            >
              <div className="w-2 h-2 rounded-full bg-emerald-500 flex items-center justify-center shrink-0">
                <div className="w-1 h-1 rounded-full bg-white animate-ping" />
              </div>
              <span className="font-extrabold text-[10px] sm:text-xs text-[#1a2b5c] uppercase tracking-wider leading-tight text-center">
                {t('hero_reg_badge', 'Govt. Registered Society • Reg No: TSR/TC/93/2025')}
              </span>
            </motion.div>
 
            {/* Glassmorphic Logo Card with Multi-Color Infinity Border Light Beam & Gentle Breathing Animation */}
            <motion.div
              initial={{ opacity: 0, scale: 0.85, y: 20 }}
              animate={{ 
                opacity: 1, 
                scale: 1, 
                y: [0, -3.5, 0] 
              }}
              transition={{ 
                opacity: { duration: 1, ease: [0.16, 1, 0.3, 1] },
                scale: { duration: 1, ease: [0.16, 1, 0.3, 1] },
                y: {
                  duration: 10,
                  repeat: Infinity,
                  repeatType: "mirror",
                  ease: "easeInOut",
                  delay: 0.8
                }
              }}
              className="relative group p-[2px] rounded-3xl sm:rounded-[38px] mb-5 sm:mb-8 flex items-center justify-center mx-auto overflow-hidden shadow-[0_12px_36px_-6px_rgba(26,43,92,0.12)]"
            >
              {/* Crisp Continuous Multi-Color Spectrum Light Tracing around the Card Perimeter */}
              <motion.div
                animate={{ rotate: 360 }}
                transition={{
                  duration: 8,
                  repeat: Infinity,
                  ease: "linear"
                }}
                className="absolute -inset-[150%] pointer-events-none -z-10 bg-[conic-gradient(from_0deg,#ff007a_0deg,#7928ca_45deg,#0070f3_90deg,#00dfd8_135deg,#10b981_180deg,#c9a227_225deg,#f59e0b_270deg,#ff4b4b_315deg,#ff007a_360deg)] opacity-100"
              />

              {/* Inner Clean Crystal Glass Surface (Pure & Sharp) */}
              <div className="relative w-full h-full p-4 sm:p-6 md:p-7 bg-white rounded-[22px] sm:rounded-[36px] flex items-center justify-center border border-white shadow-[inset_0_1px_3px_rgba(255,255,255,1)]">
                {/* Slow Gentle Breathing Logo Animation */}
                <motion.div
                  initial={{ scale: 0.9 }}
                  animate={{ 
                    scale: [1, 1.02, 1],
                  }}
                  transition={{
                    duration: 8,
                    repeat: Infinity,
                    repeatType: "mirror",
                    ease: "easeInOut",
                    delay: 0.8
                  }}
                  className="flex items-center justify-center"
                >
                  <Logo 
                    className="w-36 h-36 sm:w-44 sm:h-44 md:w-52 md:h-52 lg:w-56 lg:h-56 flex items-center justify-center mx-auto" 
                    size="lg" 
                    showGlow={false}
                    showRotatingBorder={false}
                  />
                </motion.div>
              </div>
            </motion.div>

            {/* Main Title & Subtitle optimized for clean mobile wrapping */}
            <div className="max-w-4xl space-y-4 sm:space-y-5 mb-6 sm:mb-10 flex flex-col items-center justify-center text-center mx-auto">
              <h1 className="text-xl xs:text-2xl sm:text-3xl md:text-5xl lg:text-6xl font-black text-[#1a2b5c] tracking-tight uppercase leading-snug sm:leading-[1.2] font-heading text-center px-4 sm:px-2">
                <span className="block sm:inline">{t('hero_title_1', 'HIGHRICH COMMUNITY')}</span>{' '}
                <span className="block sm:inline text-[#c9a227]">
                  {t('hero_title_2', 'REVIVAL SOCIETY')}
                </span>{' '}
                <span className="text-slate-400 font-extrabold inline-block mt-0.5 sm:mt-0">(HCRS)</span>
              </h1>
              <p className="text-slate-600 sm:text-slate-500 font-medium text-xs sm:text-base md:text-lg max-w-2xl mx-auto leading-relaxed text-center px-4 sm:px-6">
                {t('hero_subtitle', 'A Registered Society Committed To Reviving & Supporting The Highrich Community')}
              </p>
            </div>

            {/* Horizontal Line divider */}
            <div className="w-full max-w-xs h-0.5 bg-gradient-to-r from-transparent via-slate-200 to-transparent mb-8 sm:mb-10" />

            {/* Core Pillars / Professional Icons Grid */}
            <div className="w-full max-w-5xl">
              <p className="text-xs sm:text-sm font-black text-[#c9a227] uppercase tracking-widest mb-6 sm:mb-8 text-center">
                {t('hero_core_pillars', 'Our Core Pillars')}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6 text-left">
                {[
                  {
                    key: "community",
                    titleDefault: "Community Welfare",
                    descDefault: "Fostering kinship, solidarity and mutual group communication among all members.",
                    icon: Users,
                    color: "text-[#1a2b5c] bg-[#1a2b5c]/8 border-[#1a2b5c]/15"
                  },
                  {
                    key: "revival",
                    titleDefault: "Revival Efforts",
                    descDefault: "Rebuilding community confidence, outlining dynamic revival strategies, and restoring legal clarity.",
                    icon: Sparkles,
                    color: "text-[#233875] bg-[#233875]/8 border-[#233875]/15"
                  },
                  {
                    key: "support",
                    titleDefault: "Medical & Social Support",
                    descDefault: "Active social welfare initiatives, essential educational support, and continuous medical aid guidance.",
                    icon: HeartHandshake,
                    color: "text-[#c9a227] bg-[#c9a227]/8 border-[#c9a227]/15"
                  },
                  {
                    key: "legal",
                    titleDefault: "Legal Assistance",
                    descDefault: "Providing lawful help mechanisms, structured representation, and protecting member interests in forums.",
                    icon: Shield,
                    color: "text-emerald-700 bg-emerald-50 border-emerald-100"
                  }
                ].map((pillar, i) => {
                  const IconComponent = pillar.icon;
                  return (
                    <motion.div
                      key={pillar.key}
                      initial={{ opacity: 0, y: 20 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: 0.3 + i * 0.1 }}
                      whileHover={{ y: -4, borderColor: "rgba(30, 90, 168, 0.25)" }}
                      className="bg-white border border-slate-200/80 rounded-2xl p-5 sm:p-6 shadow-premium transition-all duration-300 flex flex-col justify-between h-full"
                    >
                      <div>
                        <div className={`w-12 h-12 rounded-xl flex items-center justify-center border ${pillar.color} mb-4 shrink-0 shadow-sm`}>
                          <IconComponent className="w-5 h-5 stroke-[2]" />
                        </div>
                        <h3 className="text-[#1a2b5c] font-extrabold text-sm sm:text-base leading-snug uppercase font-heading">
                          {t(`pillar_${pillar.key}_title`, pillar.titleDefault)}
                        </h3>
                      </div>
                      <p className="text-slate-600 text-xs sm:text-sm font-normal leading-relaxed mt-2.5 sm:mt-3">
                        {t(`pillar_${pillar.key}_desc`, pillar.descDefault)}
                      </p>
                    </motion.div>
                  );
                })}
              </div>
            </div>

          </div>
        </motion.div>
      </div>

      <AnimatePresence mode="wait">
        {stage === 'landing' ? (
          <motion.div
            key="landing"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, y: -10 }}
            className="w-full max-w-7xl mx-auto px-4 pb-24 space-y-16 z-10 relative"
          >
            {/* Quick Actions Section - Immediately after HCRS Introduction/Core Pillars */}
            <section className="space-y-8 max-w-6xl mx-auto pt-2" id="quick-actions">
              {/* Quick Actions Header */}
              <div className="text-center space-y-3 font-sans">
                <div className="inline-flex items-center gap-2 bg-[#c9a227]/10 text-[#1a2b5c] px-4 py-2 rounded-full border border-[#c9a227]/25 shadow-xs max-w-full flex-wrap justify-center">
                  <Zap className="w-4 h-4 text-[#c9a227] shrink-0 stroke-[2.5]" />
                  <span className="font-black text-xs uppercase tracking-wider leading-snug break-words text-center">
                    {lang === 'ml' ? 'പ്രധാന സേവനങ്ങൾ • Quick Actions' : (lang === 'hi' ? 'त्वरित सेवाएँ • Quick Actions' : 'Quick Actions • Member Services')}
                  </span>
                </div>
                <h2 className="text-2xl sm:text-3xl font-black text-[#1a2b5c] uppercase tracking-tight px-2 leading-tight">
                  HCRS <span className="text-[#c9a227]">{lang === 'ml' ? 'പ്രധാന സേവനങ്ങൾ' : (lang === 'hi' ? 'त्वरित सेवाएँ' : 'Quick Actions')}</span>
                </h2>
                <p className="text-slate-600 font-normal text-xs md:text-sm max-w-xl mx-auto">
                  {lang === 'ml' 
                    ? 'മെമ്പർഷിപ്പ് രജിസ്ട്രേഷൻ, കാർഡ് പുതുക്കൽ, സാമ്പത്തിക വിവര ശേഖരണം തുടങ്ങിയ പ്രധാന സേവനങ്ങൾ ഒറ്റ ക്ലിക്കിൽ.' 
                    : (lang === 'hi'
                      ? 'एक क्लिक में सदस्यता पंजीकरण, कार्ड नवीनीकरण और सदस्य जानकारी पोर्टल तक पहुँचें।'
                      : 'Access key membership services, renewal facilities, and verified member information portals with a single click.')}
                </p>
              </div>

              {/* Member Direct Sign-In Card - Glass Portal / Smart Card Aesthetic */}
              <div className="max-w-4xl mx-auto">
                <InfinityBorderCard
                  roundedClassName="rounded-2xl sm:rounded-3xl"
                  innerClassName="p-0 text-left bg-gradient-to-br from-[#0c1836] via-[#12234e] to-[#0a1530] text-white shadow-2xl relative overflow-hidden"
                  speed={7}
                  className="shadow-projected"
                >
                  {/* Glassmorphism ambient glow accents */}
                  <div className="absolute -top-20 -right-20 w-64 h-64 bg-[#c9a227]/20 rounded-full blur-3xl pointer-events-none" />
                  <div className="absolute -bottom-20 -left-20 w-64 h-64 bg-blue-500/15 rounded-full blur-3xl pointer-events-none" />
                  <div className="absolute inset-0 bg-[radial-gradient(#ffffff0a_1px,transparent_1px)] [background-size:16px_16px] pointer-events-none" />

                  <div className="relative z-10 p-5 sm:p-7 md:p-8">
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
                      {/* Left: Card Identity & Description */}
                      <div className="space-y-3 lg:max-w-xs shrink-0">
                        <div className="inline-flex items-center gap-2 bg-gradient-to-r from-[#c9a227]/20 to-[#c9a227]/10 text-[#f5d77f] px-3.5 py-1 rounded-full text-xs font-black uppercase tracking-wider border border-[#c9a227]/30 backdrop-blur-md shadow-xs">
                          <UserCheck className="w-3.5 h-3.5 text-[#f5d77f] stroke-[2.5]" />
                          <span>{t('quick_login_badge', 'Member Sign In Portal')}</span>
                        </div>
                        <h3 className="text-xl sm:text-2xl font-black text-white uppercase tracking-tight font-heading leading-snug">
                          {t('quick_login_title', 'Member Direct Sign In')}
                        </h3>
                        <p className="text-slate-300 text-xs sm:text-sm font-normal leading-relaxed">
                          {t('quick_login_desc', 'Enter your registered mobile number and PIN to access your membership profile.')}
                        </p>
                        <div className="hidden sm:flex items-center gap-2 text-[11px] text-slate-400 font-mono tracking-wide pt-1">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                          <span>Encrypted Member Portal • HCRS</span>
                        </div>
                      </div>

                      {/* Right: Glassmorphism Quick Login Form */}
                      <form onSubmit={handleQuickLoginSubmit} className="flex-1 w-full space-y-3.5">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {/* Mobile Number Input */}
                          <div className="space-y-1.5">
                            <label className="text-[11px] font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
                              <Phone className="w-3 h-3 text-[#c9a227]" />
                              <span>{t('quick_login_mobile_label', 'Mobile Number')}</span>
                            </label>
                            <div className="relative">
                              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-amber-400/90 font-black text-xs">
                                +91
                              </div>
                              <Input
                                type="tel"
                                inputMode="numeric"
                                maxLength={10}
                                value={quickLoginMobile}
                                onChange={(e) => {
                                  const val = e.target.value.replace(/\D/g, '').slice(0, 10);
                                  setQuickLoginMobile(val);
                                  if (quickLoginError) setQuickLoginError(null);
                                }}
                                placeholder={t('quick_login_mobile_placeholder', '10-digit mobile number')}
                                className="pl-12 h-11 sm:h-12 rounded-xl bg-white/10 hover:bg-white/15 focus:bg-white/20 border-white/20 text-white placeholder:text-slate-400 text-sm font-bold focus:border-[#c9a227] focus:ring-2 focus:ring-[#c9a227]/30 transition-all backdrop-blur-md"
                                autoComplete="tel"
                              />
                            </div>
                          </div>

                          {/* PIN / Password Input */}
                          <div className="space-y-1.5">
                            <label className="text-[11px] font-bold text-slate-200 uppercase tracking-wider flex items-center gap-1.5">
                              <Lock className="w-3 h-3 text-[#c9a227]" />
                              <span>{t('quick_login_pin_label', 'Password / PIN')}</span>
                            </label>
                            <div className="relative">
                              <Input
                                type={showQuickPin ? 'text' : 'password'}
                                value={quickLoginPin}
                                onChange={(e) => {
                                  setQuickLoginPin(e.target.value);
                                  if (quickLoginError) setQuickLoginError(null);
                                }}
                                placeholder={t('quick_login_pin_placeholder', 'Default: 123456')}
                                className="pr-10 h-11 sm:h-12 rounded-xl bg-white/10 hover:bg-white/15 focus:bg-white/20 border-white/20 text-white placeholder:text-slate-400 text-sm font-bold focus:border-[#c9a227] focus:ring-2 focus:ring-[#c9a227]/30 transition-all backdrop-blur-md"
                                autoComplete="current-password"
                              />
                              <button
                                type="button"
                                onClick={() => setShowQuickPin(!showQuickPin)}
                                className="absolute inset-y-0 right-0 pr-3.5 flex items-center text-slate-300 hover:text-white cursor-pointer transition-colors"
                                tabIndex={-1}
                                aria-label="Toggle password visibility"
                              >
                                {showQuickPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4 text-slate-300" />}
                              </button>
                            </div>
                          </div>
                        </div>

                        {quickLoginError && (
                          <div className="text-xs font-bold text-red-200 bg-red-950/70 border border-red-500/50 rounded-xl p-3 flex items-center gap-2 animate-in fade-in backdrop-blur-md">
                            <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
                            <span>{quickLoginError}</span>
                          </div>
                        )}

                        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-1">
                          <div className="flex items-center gap-2 text-[11px] font-medium text-slate-300 order-2 sm:order-1 flex-wrap">
                            <span className="bg-white/10 px-2.5 py-0.5 rounded-full border border-white/10">
                              {t('quick_login_default_pin', 'Default PIN')}: <strong className="text-[#f5d77f] font-bold">123456</strong>
                            </span>
                            <span>•</span>
                            <button
                              type="button"
                              onClick={onLoginClick}
                              className="text-[#f5d77f] hover:text-white hover:underline font-bold cursor-pointer transition-colors"
                            >
                              {t('quick_login_forgot_pin', 'Forgot Password?')}
                            </button>
                          </div>

                          <Button
                            type="submit"
                            disabled={isQuickLoggingIn}
                            className="w-full sm:w-auto h-11 sm:h-12 px-7 rounded-xl font-black text-xs uppercase tracking-widest bg-gradient-to-r from-[#c9a227] via-[#d4ad2b] to-[#c9a227] hover:brightness-110 text-[#0c1836] shadow-lg shadow-[#c9a227]/25 hover:shadow-[#c9a227]/40 transition-all flex items-center justify-center gap-2 order-1 sm:order-2 shrink-0 cursor-pointer border border-[#f5d77f]/40"
                          >
                            {isQuickLoggingIn ? (
                              <>
                                <RefreshCw className="w-4 h-4 animate-spin" />
                                <span>{t('quick_login_submitting', 'Signing in...')}</span>
                              </>
                            ) : (
                              <>
                                <LogIn className="w-4 h-4 stroke-[2.5]" />
                                <span>{t('quick_login_submit_btn', 'Sign In')}</span>
                              </>
                            )}
                          </Button>
                        </div>
                      </form>
                    </div>
                  </div>
                </InfinityBorderCard>
              </div>

              {/* Unified Key Services Glass Card (New Membership, Renewal, Settlement in 1 Glass Card) */}
              <div className="max-w-6xl mx-auto">
                <InfinityBorderCard
                  roundedClassName="rounded-2xl sm:rounded-3xl"
                  innerClassName="p-5 sm:p-7 md:p-8 text-left bg-gradient-to-br from-white/95 via-slate-50/90 to-white/95 backdrop-blur-xl shadow-xl relative overflow-hidden border border-slate-100"
                  speed={8}
                  className="shadow-projected"
                >
                  {/* Glassmorphism ambient glow accents */}
                  <div className="absolute -top-24 -right-24 w-80 h-80 bg-[#c9a227]/10 rounded-full blur-3xl pointer-events-none" />
                  <div className="absolute -bottom-24 -left-24 w-80 h-80 bg-[#1a2b5c]/10 rounded-full blur-3xl pointer-events-none" />
                  
                  <div className="relative z-10 space-y-6">
                    {/* Header inside the unified card */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200/80">
                      <div className="space-y-1">
                        <div className="inline-flex items-center gap-2 bg-[#1a2b5c]/8 text-[#1a2b5c] px-3.5 py-1 rounded-full text-xs font-black uppercase tracking-wider border border-[#1a2b5c]/15">
                          <Layers className="w-3.5 h-3.5 text-[#1a2b5c] stroke-[2.5]" />
                          <span>{t('unified_services_badge', 'Key Membership & Financial Services')}</span>
                        </div>
                        <h3 className="text-xl sm:text-2xl font-black text-[#1a2b5c] uppercase tracking-tight font-heading">
                          {t('unified_services_title', 'Membership, Renewal & Statement-Verification')}
                        </h3>
                      </div>
                      <p className="text-slate-600 text-xs sm:text-sm font-normal max-w-md">
                        {t('unified_services_desc', 'Select a service below for New Registration, Annual Card Renewal, or the Member Statement & Verification Form.')}
                      </p>
                    </div>

                    {/* 3 Core Services Inside One Unified Card */}
                    {/* v5: quick colour chooser so members instantly see New (green) vs Renewal (blue) vs Form (gold) */}
                    <div className="grid grid-cols-3 gap-2 sm:gap-3 mb-5">
                      <button type="button" onClick={() => setStage('guidelines')} className="flex flex-col items-center justify-center gap-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-2 py-3 shadow-md cursor-pointer">
                        <UserPlus className="w-5 h-5" />
                        <span className="text-[11px] sm:text-xs font-black leading-tight text-center">പുതിയ അംഗത്വം</span>
                        <span className="text-[10px] font-bold opacity-90">New • ₹200</span>
                      </button>
                      <button type="button" onClick={onRenew} className="flex flex-col items-center justify-center gap-1 rounded-xl bg-blue-600 hover:bg-blue-700 text-white px-2 py-3 shadow-md cursor-pointer">
                        <RefreshCw className="w-5 h-5" />
                        <span className="text-[11px] sm:text-xs font-black leading-tight text-center">കാർഡ് പുതുക്കൽ</span>
                        <span className="text-[10px] font-bold opacity-90">Renewal • ₹100</span>
                      </button>
                      <button type="button" onClick={() => { setClaimMobile(''); setClaimResult(null); setStage('claim_check'); }} className="flex flex-col items-center justify-center gap-1 rounded-xl bg-[#c9a227] hover:brightness-105 text-[#0c1836] px-2 py-3 shadow-md cursor-pointer">
                        <FileSpreadsheet className="w-5 h-5" />
                        <span className="text-[11px] sm:text-xs font-black leading-tight text-center">സ്റ്റേറ്റ്മെന്റ് ഫോം</span>
                        <span className="text-[10px] font-bold opacity-90">Statement</span>
                      </button>
                    </div>

                    
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
                      {/* Service 1: New Membership */}
                      <div className="group relative flex flex-col justify-between p-5 sm:p-6 rounded-2xl bg-gradient-to-b from-white/90 to-slate-50/80 border-2 border-emerald-500 border-t-[6px] shadow-sm hover:shadow-md transition-all duration-300 backdrop-blur-md">
                        <div className="space-y-4">
                          <div className="flex items-center justify-between gap-2">
                            <div className="bg-emerald-100 w-12 h-12 rounded-xl flex items-center justify-center text-emerald-700 group-hover:scale-105 transition-transform shadow-xs border border-emerald-300">
                              <UserPlus className="w-6 h-6 stroke-[2.2]" />
                            </div>
                            <span className="inline-flex bg-emerald-100 text-emerald-800 border border-emerald-300 font-black text-[10px] sm:text-[11px] tracking-wider uppercase px-3 py-1 rounded-full shadow-2xs">
                              {t('card_new_membership_badge', 'New Membership • ₹200')}
                            </span>
                          </div>

                          <div className="space-y-2">
                            <h4 className="text-base sm:text-lg font-black text-[#1a2b5c] tracking-tight uppercase font-heading leading-snug">
                              {t('card_new_membership_title', 'New Membership')}
                            </h4>
                            <p className="text-slate-600 text-xs sm:text-sm font-normal leading-relaxed">
                              {t('card_new_membership_desc', 'Register as an official active member to gain community credentials and benefits.')}
                            </p>
                            <p className="text-emerald-700 text-xs font-black">ആദ്യമായി അംഗമാകുന്നവർക്ക് മാത്രം • First-time members only</p>
                          </div>
                        </div>

                        <Button 
                          onClick={() => setStage('guidelines')}
                          className="w-full mt-6 min-h-11 sm:min-h-12 h-auto py-3 whitespace-normal text-center leading-tight rounded-xl text-xs font-black bg-emerald-600 hover:bg-emerald-700 text-white transition-all flex items-center justify-center gap-2 uppercase tracking-wide shadow-md hover:shadow-lg cursor-pointer"
                        >
                          <span>{t('card_new_membership_btn', 'Register Now')}</span>
                          <ChevronRight className="w-4 h-4" />
                        </Button>
                      </div>

                      {/* Service 2: Card Renewal */}
                      <div className="group relative flex flex-col justify-between p-5 sm:p-6 rounded-2xl bg-gradient-to-b from-white/90 to-slate-50/80 border-2 border-blue-500 border-t-[6px] shadow-sm hover:shadow-md transition-all duration-300 backdrop-blur-md">
                        <div className="space-y-4">
                          <div className="flex items-center justify-between gap-2">
                            <div className="bg-blue-100 w-12 h-12 rounded-xl flex items-center justify-center text-blue-700 group-hover:scale-105 transition-transform shadow-xs border border-blue-300">
                              <RefreshCw className="w-6 h-6 stroke-[2.2]" />
                            </div>
                            <span className="inline-flex bg-blue-100 text-blue-800 border border-blue-300 font-black text-[10px] sm:text-[11px] tracking-wider uppercase px-3 py-1 rounded-full shadow-2xs">
                              {t('card_renew_membership_badge', 'Membership Renewal • ₹100')}
                            </span>
                          </div>

                          <div className="space-y-2">
                            <h4 className="text-base sm:text-lg font-black text-[#1a2b5c] tracking-tight uppercase font-heading leading-snug">
                              {t('card_renew_membership_title', 'Renew card')}
                            </h4>
                            <p className="text-slate-600 text-xs sm:text-sm font-normal leading-relaxed">
                              {t('card_renew_membership_desc', 'Renew your existing membership card easily with quick online processing.')}
                            </p>
                            <p className="text-blue-700 text-xs font-black">ഇപ്പോൾ HCRS കാർഡ് ഉള്ളവർക്ക് • Existing card holders</p>
                          </div>
                        </div>

                        <Button 
                          onClick={onRenew}
                          className="w-full mt-6 min-h-11 sm:min-h-12 h-auto py-3 whitespace-normal text-center leading-tight rounded-xl text-xs font-black bg-blue-600 hover:bg-blue-700 text-white transition-all flex items-center justify-center gap-2 uppercase tracking-wide shadow-md hover:shadow-lg cursor-pointer"
                        >
                          <span>{t('card_renew_membership_btn', 'Renew Card Now')}</span>
                          <ChevronRight className="w-4 h-4" />
                        </Button>
                      </div>

                      {/* Service 3: Finance / Settlement Form */}
                      <div className="group relative flex flex-col justify-between p-5 sm:p-6 rounded-2xl bg-gradient-to-b from-white/90 to-slate-50/80 border-2 border-[#c9a227] border-t-[6px] shadow-sm hover:shadow-md transition-all duration-300 backdrop-blur-md">
                        <div className="space-y-4">
                          <div className="flex items-center justify-between gap-2">
                            <div className="bg-[#c9a227]/15 w-12 h-12 rounded-xl flex items-center justify-center text-[#c9a227] group-hover:scale-105 transition-transform shadow-xs border border-[#c9a227]/30">
                              <FileSpreadsheet className="w-6 h-6 stroke-[2.2]" />
                            </div>
                            <span className="inline-flex bg-[#c9a227]/15 text-[#917112] border border-[#c9a227]/30 font-black text-[10px] sm:text-[11px] tracking-wider uppercase px-3 py-1 rounded-full shadow-2xs">
                              {t('card_registry_badge', 'Member records • Company verifies')}
                            </span>
                          </div>

                          <div className="space-y-2">
                            <h4 className="text-base sm:text-lg font-black text-[#1a2b5c] tracking-tight uppercase font-heading leading-snug">
                              {t('card_registry_title', 'Member Statement & Verification Form')}
                            </h4>
                            <p className="text-slate-600 text-xs sm:text-sm font-normal leading-relaxed">
                              {t('card_registry_desc', 'Record the amount you paid and received, from memory. Company-appointed staff will check it against company records and record the correct figure.')}
                            </p>
                          </div>
                        </div>

                        <Button 
                          onClick={() => {
                            setClaimMobile('');
                            setClaimResult(null);
                            setStage('claim_check');
                          }}
                          className="w-full mt-6 min-h-11 sm:min-h-12 h-auto py-3 whitespace-normal text-center leading-tight rounded-xl text-xs font-black bg-gradient-to-r from-[#c9a227] via-[#d4ad2b] to-[#c9a227] hover:brightness-105 text-[#0c1836] transition-all flex items-center justify-center gap-2 uppercase tracking-wide shadow-md hover:shadow-lg cursor-pointer border border-[#f5d77f]/40"
                        >
                          <span>{t('card_registry_btn', 'Fill the Form')}</span>
                          <ChevronRight className="w-4 h-4" />
                        </Button>
                      </div>
                    </div>
                  </div>
                </InfinityBorderCard>
              </div>
            </section>

            {/* Admin-selected current main video. The YouTube iframe is loaded only after a click. */}
            {settings.homeVideoUrl && (
              <section className="mx-auto max-w-3xl space-y-4 pt-4" id="latest-video-update">
                <div className="text-center">
                  <span className="inline-flex rounded-full border border-red-200 bg-red-50 px-4 py-1.5 text-[10px] font-black uppercase tracking-widest text-red-700">Latest Video Update • ഏറ്റവും പുതിയ വീഡിയോ</span>
                </div>
                <YouTubeVideoCard
                  url={settings.homeVideoUrl}
                  title={settings.homeVideoTitle || 'HCRS Latest Update'}
                  description="പുതിയ അറിയിപ്പുകളും പ്രധാന വിവരങ്ങളും വീഡിയോയിൽ കാണാം"
                />
              </section>
            )}

            {/* Featured Campaign Section */}
            {janamailConfig?.active !== false && (
              <section className="space-y-8 max-w-6xl mx-auto pt-4" id="featured-campaign">
                <div className="text-center space-y-3 font-sans">
                  <div className="inline-flex items-center gap-2 bg-blue-500/10 text-[#1a2b5c] px-4 py-2 rounded-full border border-blue-200 shadow-xs max-w-full flex-wrap justify-center">
                    <Megaphone className="w-4 h-4 text-[#1a2b5c] shrink-0 animate-pulse stroke-[2.5]" />
                    <span className="font-black text-xs uppercase tracking-wider leading-snug break-words text-center">Featured Campaign • ജനകീയ ക്യാമ്പയിൻ</span>
                  </div>
                  <h2 className="text-2xl sm:text-3xl font-black text-[#1a2b5c] uppercase tracking-tight px-2 leading-tight">
                    HCRS <span className="text-blue-600">Featured Campaign</span>
                  </h2>
                  <p className="text-slate-700 font-normal text-xs md:text-sm max-w-xl mx-auto">
                    Participate in our official active community drives designed to bring attention to member causes.
                  </p>
                </div>

                {/* Full Display Premium Campaign Card with Glass Line Effect */}
                <InfinityBorderCard 
                  onClick={onJanamailClick}
                  roundedClassName="rounded-[32px] max-w-3xl mx-auto"
                  innerClassName="p-5 sm:p-7 space-y-6 cursor-pointer"
                  className="hover:-translate-y-1 transition-transform duration-300 group/card"
                  speed={10}
                >
                  {/* Full Image Display Container */}
                  <div className="w-full overflow-hidden rounded-2xl bg-slate-900/5 border border-slate-200 relative flex items-center justify-center p-2 sm:p-3">
                    <img
                      src={janamailConfig?.artworkUrl || "https://i.ibb.co/B5YWH43C/IMG-20260706-WA0108.jpg"}
                      alt="Operation Janamail Campaign Banner"
                      referrerPolicy="no-referrer"
                      className="w-full h-auto max-h-[580px] sm:max-h-[680px] object-contain rounded-xl shadow-xs transition-transform duration-500 group-hover/card:scale-[1.01]"
                    />
                    {(() => {
                      const status = janamailConfig?.campaignStatus;
                      if (status === "draft") {
                        return (
                          <div className="absolute top-4 left-4 bg-amber-500 text-white text-[10px] sm:text-xs font-black uppercase tracking-widest px-3.5 py-1.5 rounded-full shadow-lg flex items-center gap-1.5 border border-white/20">
                            <span className="w-2 h-2 rounded-full bg-white animate-pulse" />
                            <span>DRAFT CAMPAIGN</span>
                          </div>
                        );
                      } else if (status === "completed" || status === "disabled") {
                        return (
                          <div className="absolute top-4 left-4 bg-red-600 text-white text-[10px] sm:text-xs font-black uppercase tracking-widest px-3.5 py-1.5 rounded-full shadow-lg flex items-center gap-1.5 border border-white/20">
                            <span className="w-2 h-2 rounded-full bg-white" />
                            <span>CAMPAIGN COMPLETED</span>
                          </div>
                        );
                      } else {
                        return (
                          <div className="absolute top-4 left-4 bg-[#c9a227] text-white text-[10px] sm:text-xs font-black uppercase tracking-widest px-3.5 py-1.5 rounded-full shadow-lg flex items-center gap-1.5 border border-white/20">
                            <span className="w-2 h-2 rounded-full bg-white animate-ping" />
                            <span>ACTIVE CAMPAIGN</span>
                          </div>
                        );
                      }
                    })()}
                  </div>

                  {/* Campaign Details Section */}
                  <div className="space-y-4 text-left font-sans px-1 w-full">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
                      <div>
                        <h3 className="text-xl sm:text-2xl md:text-3xl font-black text-[#1a2b5c] tracking-tight uppercase font-heading group-hover/card:text-blue-600 transition-colors leading-snug">
                          {janamailConfig?.campaignName || "Operation Janamail"}
                        </h3>
                        <p className="text-sm sm:text-base font-black text-red-600 tracking-tight leading-snug mt-1">
                          {janamailConfig?.campaignTagline || "ജനങ്ങൾ ഉണർന്നു... അധികാരികളേ ഉണരൂ"}
                        </p>
                      </div>
                      <div className="shrink-0">
                        <span className="inline-flex items-center gap-1.5 bg-blue-50 text-blue-800 px-3.5 py-1.5 rounded-full text-xs font-black uppercase tracking-wider border border-blue-200 shadow-xs">
                          <Mail className="w-3.5 h-3.5 text-blue-600" />
                          <span>Official Campaign</span>
                        </span>
                      </div>
                    </div>
                    
                    <p className="text-slate-700 font-medium text-xs sm:text-sm leading-relaxed">
                      {janamailConfig?.campaignIntroduction || "ഭരണകൂടത്തിന്റെ കണ്ണുതുറപ്പിക്കാൻ ഒരു ജനകീയ ഇമെയിൽ പ്രസ്ഥാനം. പൊതുജനങ്ങളുടെ അഭിപ്രായങ്ങളും ആവശ്യങ്ങളും ബന്ധപ്പെട്ട അധികാരികളെ അറിയിക്കാനുള്ള പൊതുപങ്കാളിത്ത ഇമെയിൽ ക്യാമ്പയിൻ."}
                    </p>

                    <div className="pt-2">
                      <Button
                        onClick={(e) => {
                          e.stopPropagation();
                          onJanamailClick?.();
                        }}
                        className="w-full sm:w-auto bg-blue-600 hover:bg-blue-700 text-white font-black text-xs sm:text-sm px-8 py-5.5 rounded-2xl shadow-lg hover:shadow-xl transition-all hover:-translate-y-0.5 duration-200 flex items-center justify-center gap-2.5 group cursor-pointer"
                      >
                        <span className="text-base">📧</span>
                        <span>Participate Now / ഇമെയിൽ അയയ്ക്കാം (പങ്കാളിയാവുക)</span>
                        <ChevronRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
                      </Button>
                    </div>
                  </div>
                </InfinityBorderCard>

                {/* Directly BELOW the campaign card, Public Sharing section with high-contrast theme */}
                <div className="max-w-3xl mx-auto bg-[#1a2b5c] border border-[#233875] rounded-[28px] p-6 shadow-premium flex flex-col md:flex-row items-center gap-6">
                  {/* QR Code Canvas */}
                  <div className="relative bg-white p-3 rounded-2xl shadow-xs border border-slate-200/80 w-36 h-36 flex flex-col items-center justify-center shrink-0">
                    <canvas ref={qrCanvasRef} className="w-28 h-28 block" />
                  </div>

                  {/* Sharing details and actions */}
                  <div className="flex-1 text-left space-y-3 font-sans w-full">
                    <div className="inline-flex items-center gap-1.5 bg-amber-400/20 border border-amber-400/40 text-amber-300 px-2.5 py-0.5 rounded-md text-[10px] font-black uppercase tracking-wider">
                      <QrCode className="w-3.5 h-3.5" />
                      <span>QR &amp; SHARE</span>
                    </div>

                    <h4 className="text-base font-black text-white uppercase tracking-tight leading-snug">
                      ക്യാമ്പയിൻ പങ്കുവെക്കാം (Public Sharing)
                    </h4>
                    
                    <p className="text-xs text-slate-200 font-medium leading-relaxed">
                      ഈ ക്യാമ്പയിൻ ലിങ്ക് മറ്റുള്ളവരിലേക്ക് ഷെയർ ചെയ്തുകൊണ്ട് എല്ലാവരെയും ഇതിന്റെ ഭാഗമാക്കൂ.
                    </p>

                    {/* Public Campaign Link Box */}
                    <div className="bg-slate-950/90 border border-slate-700/80 rounded-xl px-3 py-2 text-xs font-mono text-amber-300 select-all break-all shadow-inner font-bold">
                      {campaignUrl}
                    </div>

                    <div className="flex flex-col sm:flex-row gap-2 pt-1">
                      {/* Share Button */}
                      <Button
                        onClick={handleShare}
                        className="flex-1 bg-blue-600 hover:bg-blue-500 text-white font-black text-xs h-10 rounded-xl shadow-md flex items-center justify-center gap-2 cursor-pointer transition-colors"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        <span>ഷെയർ ചെയ്യാം (Share)</span>
                      </Button>

                      {/* Copy Link Button */}
                      <Button
                        onClick={handleCopyLink}
                        variant="outline"
                        className={cn(
                          "flex-1 font-black text-xs h-10 rounded-xl shadow-md flex items-center justify-center gap-2 cursor-pointer border transition-colors",
                          copiedLink
                            ? "bg-emerald-600 border-emerald-500 text-white hover:bg-emerald-700 hover:text-white"
                            : "bg-white/10 border-white/25 text-white hover:bg-white/20 hover:text-white"
                        )}
                      >
                        {copiedLink ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-white animate-pulse" />
                            <span>Copied!</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5 text-white" />
                            <span>Copy Link</span>
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                </div>
              </section>
            )}

            {/* TODAY'S UPDATE BOX (ഇന്നത്തെ അപ്ഡേഷൻ) */}
            {(() => {
              const currentAnn = activeAnnouncementsList[currentAnnounceIndex] || activeAnnouncementsList[0];

              if (!settings?.announcementActive || !currentAnn) return null;

              return (
                <div 
                  id="home_announcement_box" 
                  className="max-w-4xl mx-auto w-full bg-white border-l-4 border-[#1a2b5c] border-y border-r border-slate-200/80 rounded-2xl p-6 md:p-10 shadow-premium relative overflow-hidden transition-all duration-300 text-left"
                  onMouseEnter={() => {
                    setIsAutoPlaying(false);
                    setUserInteracted(true);
                  }}
                  onTouchStart={() => {
                    setIsAutoPlaying(false);
                    setUserInteracted(true);
                  }}
                >
                  {/* Top Accent line */}
                  <div className="absolute top-0 inset-x-0 h-[2.5px] bg-gradient-to-r from-[#1a2b5c] via-[#233875] to-[#c9a227]" />

                  {/* Header Status & Navigation indicators */}
                  <div className="flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4 mb-6">
                    <div className="flex items-center gap-2.5">
                      <span className="bg-slate-50 text-[#1a2b5c] font-extrabold uppercase px-4 py-2 rounded-lg text-[10px] md:text-xs tracking-wider border border-slate-200/60 flex items-center gap-2">
                        <span className={cn(
                          "w-2 h-2 rounded-full",
                          isAutoPlaying ? "bg-emerald-500 animate-pulse" : "bg-slate-400"
                        )}></span>
                        ഏറ്റവും പുതിയ വിവരങ്ങൾ / NEW LIVE UPDATE
                      </span>
                      
                      {activeAnnouncementsList.length > 1 && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setIsAutoPlaying(!isAutoPlaying);
                            setUserInteracted(true);
                          }}
                          className="bg-slate-50 hover:bg-slate-100 text-slate-700 rounded-xl p-2 border border-slate-200 transition-all duration-200 text-xs shadow-sm"
                          title={isAutoPlaying ? "Auto-scroll Pause" : "Auto-scroll Play"}
                        >
                          {isAutoPlaying ? <Pause className="w-3.5 h-3.5 text-[#1a2b5c]" /> : <Play className="w-3.5 h-3.5 text-[#c9a227]" />}
                        </button>
                      )}
                    </div>

                    {activeAnnouncementsList.length > 1 && (
                      <div className="flex flex-col sm:flex-row items-center gap-3 self-center md:self-auto">
                        {/* Auto scroll status indicator badge */}
                        <span className={cn(
                          "text-[9px] font-extrabold tracking-widest uppercase px-3.5 py-1.5 rounded-lg border",
                          isAutoPlaying 
                            ? "bg-emerald-50 text-emerald-800 border-emerald-200 animate-pulse"
                            : "bg-amber-50/50 text-amber-800 border-amber-100"
                        )}>
                          {isAutoPlaying 
                            ? "🔄 ഓട്ടോ സ്ക്രോൾ വിവരങ്ങൾ (Auto Scrolling)"
                            : "⏸️ താൽക്കാലികമായി നിർത്തിയിരിക്കുന്നു (Paused / Touch to read)"
                          }
                        </span>

                        <span className="bg-slate-50 text-slate-600 font-mono text-[10px] font-extrabold px-4 py-1.5 rounded-lg border border-slate-200 shadow-sm uppercase tracking-wider">
                          UPDATE {currentAnnounceIndex + 1} OF {activeAnnouncementsList.length}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Bullet progress / Dot Indicator page control panel */}
                  {activeAnnouncementsList.length > 1 && (
                    <div className="flex justify-center items-center gap-2 mb-6 bg-slate-50/80 py-2.5 px-4 rounded-xl border border-slate-200 max-w-sm mx-auto shadow-sm">
                      {activeAnnouncementsList.map((ann, idx) => (
                        <button
                          key={ann.id || idx}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setCurrentAnnounceIndex(idx);
                            setIsAutoPlaying(false);
                            setUserInteracted(true);
                          }}
                          className={cn(
                            "h-2 rounded-full transition-all duration-300 relative",
                            currentAnnounceIndex === idx 
                              ? "w-8 bg-[#1a2b5c]" 
                              : "w-2 bg-slate-300 hover:bg-slate-400"
                          )}
                          title={`Go to update ${idx + 1}`}
                        >
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Slide Content Animation Wrapper for dynamic visible changes */}
                  <AnimatePresence mode="wait">
                    <motion.div
                      key={currentAnnounceIndex}
                      initial={{ opacity: 0, x: 15 }}
                      animate={{ opacity: 1, x: 0 }}
                      exit={{ opacity: 0, x: -15 }}
                      transition={{ duration: 0.25, ease: "easeOut" }}
                      className="space-y-6"
                    >
                      {currentAnn.imageUrl && (
                        <div className="mb-6 flex justify-center max-w-lg mx-auto overflow-hidden rounded-2xl border border-slate-200/60 bg-slate-50 p-2 shadow-premium">
                          <img 
                            src={extractDirectImageUrl(currentAnn.imageUrl)} 
                            alt={currentAnn.title}
                            className="w-full h-auto max-h-[450px] object-contain rounded-xl transition-transform duration-500 hover:scale-[1.01]"
                            referrerPolicy="no-referrer"
                            loading="lazy"
                          />
                        </div>
                      )}

                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 pb-4 border-b border-slate-100 text-left">
                        <div className="flex items-center gap-3">
                          <span className="p-3 rounded-xl bg-[#1a2b5c]/6 text-[#1a2b5c] flex items-center justify-center border border-[#1a2b5c]/10 shadow-sm">
                            <RefreshCw className="w-5 h-5 text-[#1a2b5c] stroke-[2]" />
                          </span>
                          <div>
                            <h3 className="text-lg md:text-xl font-extrabold text-[#1a2b5c] uppercase tracking-tight font-heading">
                              {currentAnn.title}
                            </h3>
                            <p className="text-[10px] text-slate-400 font-extrabold uppercase tracking-widest mt-1">Notification Center / അറിയിപ്പ് കോളം</p>
                          </div>
                        </div>
                        {currentAnn.caseDate && (
                          <span className="self-start sm:self-center bg-[#c9a227] text-white px-4 py-1.5 rounded-lg font-bold text-xs tracking-wider uppercase font-mono shadow-sm">
                            {currentAnn.caseDate}
                          </span>
                        )}
                      </div>

                      {currentAnn.text && (
                        <div className="text-slate-600 text-xs md:text-sm font-normal leading-relaxed mb-6 whitespace-pre-wrap bg-slate-50/50 p-5 md:p-6 rounded-xl border border-slate-200/60 shadow-sm text-left">
                          {currentAnn.text}
                        </div>
                      )}

                      {/* Case Related Detailed Specifications */}
                      {(currentAnn.caseNo || currentAnn.caseName || currentAnn.court || currentAnn.advocate || currentAnn.judgeBench) && (
                        <div className="bg-white border border-slate-200/60 rounded-xl p-5 md:p-6 mb-6 space-y-3 shadow-premium relative overflow-hidden text-left">
                          <div className="absolute top-0 right-0 bg-[#c9a227]/10 text-[#c9a227] font-black font-mono text-[9px] px-3.5 py-1.5 rounded-bl-xl uppercase tracking-wider">
                            Case Profile / കേസ് വിവരങ്ങൾ
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                            {currentAnn.caseNo && (
                              <div className="flex flex-col gap-1 border-b border-slate-100 pb-2 md:border-b-0 md:pb-0">
                                <span className="font-extrabold text-slate-400 uppercase tracking-widest text-[9px]">കേസ് നമ്പർ (Case No.):</span>
                                <span className="font-bold text-slate-900 text-sm font-mono">{currentAnn.caseNo}</span>
                              </div>
                            )}
                            {currentAnn.caseName && (
                              <div className="flex flex-col gap-1 border-b border-slate-100 pb-2 md:border-b-0 md:pb-0">
                                <span className="font-extrabold text-slate-400 uppercase tracking-widest text-[9px]">ആയ കേസ് (Case Name):</span>
                                <span className="font-bold text-slate-900 text-sm leading-snug">{currentAnn.caseName}</span>
                              </div>
                            )}
                            {currentAnn.court && (
                              <div className="flex flex-col gap-1 border-b border-slate-100 pb-2 md:border-b-0 md:pb-0">
                                <span className="font-extrabold text-slate-400 uppercase tracking-widest text-[9px]">കോടതി (Court):</span>
                                <span className="font-bold text-slate-900 text-sm">{currentAnn.court}</span>
                              </div>
                            )}
                            {currentAnn.advocate && (
                              <div className="flex flex-col gap-1 border-b border-slate-100 pb-2 md:border-b-0 md:pb-0">
                                <span className="font-extrabold text-slate-400 uppercase tracking-widest text-[9px]">അഭിഭാഷകൻ (Advocate):</span>
                                <span className="font-bold text-slate-900 text-sm">{currentAnn.advocate}</span>
                              </div>
                            )}
                            {currentAnn.judgeBench && (
                              <div className="flex flex-col gap-1 col-span-1 md:col-span-2">
                                <span className="font-extrabold text-slate-400 uppercase tracking-widest text-[9px]">ബെഞ്ച് (Judge/Bench):</span>
                                <span className="font-bold text-slate-900 text-sm leading-relaxed">{currentAnn.judgeBench}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </motion.div>
                  </AnimatePresence>

                  {/* Multi-announcements dynamic action controllers */}
                  {activeAnnouncementsList.length > 1 && (
                    <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-4 border-t border-slate-100 mt-6">
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCurrentAnnounceIndex((prev) => (prev - 1 + activeAnnouncementsList.length) % activeAnnouncementsList.length);
                          setIsAutoPlaying(false);
                          setUserInteracted(true);
                        }}
                        className="text-slate-500 hover:text-[#1a2b5c] hover:bg-slate-50 rounded-xl py-2.5 px-4 text-xs font-bold flex items-center gap-1.5 transition-all text-left self-stretch sm:self-auto justify-center border border-transparent hover:border-slate-200"
                      >
                        <ChevronLeft className="w-4 h-4 text-[#c9a227]" />
                        മുൻപത്തെ എഴുത്ത് (PREV)
                      </Button>

                      <div className="flex gap-2 w-full sm:w-auto">
                        <Button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setCurrentAnnounceIndex(0);
                            setIsAutoPlaying(true);
                            setUserInteracted(false);
                            toast.success('തിരഞ്ഞെടുപ്പ് ആദ്യ അറിയിപ്പിലേക്ക് റീസെറ്റ് ചെയ്തിരിക്കുന്നു.');
                          }}
                          className="bg-slate-50 text-slate-600 hover:text-slate-900 hover:bg-slate-100 text-xs font-bold px-4 py-2.5 rounded-xl border border-slate-200 flex items-center justify-center gap-2 flex-1 sm:flex-initial transition-colors"
                        >
                          <RefreshCw className="w-3.5 h-3.5 text-[#1a2b5c]" />
                          ആദ്യം മുതൽ (RESET)
                        </Button>

                        <Button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setCurrentAnnounceIndex((prev) => (prev + 1) % activeAnnouncementsList.length);
                            setIsAutoPlaying(false);
                            setUserInteracted(true);
                          }}
                          className="bg-[#c9a227] hover:bg-[#ab851c] text-white font-bold text-xs px-5 py-2.5 rounded-xl flex items-center justify-center gap-2 shadow-premium flex-1 sm:flex-initial transition-all hover:-translate-y-0.5 duration-200"
                        >
                          {t('btn_next_update', "അടുത്ത അപ്ഡേഷൻ (NEXT)")}
                          <ChevronRight className="w-4 h-4 text-white" />
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* About HCRS & Our Mission Section - Redesigned to exact specifications */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 max-w-6xl mx-auto pt-12 sm:pt-16 md:pt-20 text-left font-sans">
              
              {/* Left Column (lg:col-span-5): ABOUT HCRS */}
              <motion.div 
                initial={{ opacity: 0, y: 15 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ duration: 0.5 }}
                className="lg:col-span-5 space-y-6 flex flex-col justify-between"
              >
                <div className="bg-white border border-slate-200/80 p-8 md:p-10 rounded-3xl shadow-premium relative h-full flex flex-col justify-between overflow-hidden">
                  <div className="absolute top-0 right-0 w-24 h-24 bg-slate-50/50 rounded-full pointer-events-none max-md:hidden" />
                  
                  <div className="space-y-6">
                    <div className="inline-flex items-center gap-2 bg-[#c9a227]/6 text-[#c9a227] px-3.5 py-1.5 rounded-full border border-[#c9a227]/10">
                      <Building2 className="w-4 h-4 stroke-[2]" />
                      <span className="font-extrabold text-[10px] uppercase tracking-widest">About HCRS • ഞങ്ങളെക്കുറിച്ച്</span>
                    </div>

                    <h2 className="text-2xl font-black text-[#1a2b5c] tracking-tight uppercase leading-none font-heading">
                      About <span className="text-[#c9a227]">HCRS</span>
                    </h2>

                    <div className="space-y-5 text-sm text-slate-700 font-normal leading-relaxed">
                      <div className="flex gap-4 items-start group">
                        <div className="w-10 h-10 rounded-xl bg-slate-50 border border-slate-200 text-[#1a2b5c] flex items-center justify-center shrink-0 shadow-sm">
                          <Building2 className="w-5 h-5 text-[#c9a227]" />
                        </div>
                        <p className="pt-0.5 text-xs sm:text-sm md:text-base font-normal text-slate-700 leading-relaxed">
                          <strong className="text-[#1a2b5c] font-extrabold">HIGHRICH COMMUNITY REVIVAL SOCIETY (HCRS)</strong> is a legally registered non-profit organization formed in 2025 in Thrissur, Kerala.
                        </p>
                      </div>

                      <div className="flex gap-4 items-start group">
                        <div className="w-10 h-10 rounded-xl bg-slate-50 border border-slate-200 text-[#1a2b5c] flex items-center justify-center shrink-0 shadow-sm">
                          <Users className="w-5 h-5 text-[#1a2b5c]" />
                        </div>
                        <p className="pt-0.5 text-xs sm:text-sm md:text-base font-normal text-slate-700 leading-relaxed">
                          HCRS was established as a <strong className="text-[#1a2b5c] font-extrabold">revival committee</strong> for the members of Highrich Online Shoppe.
                        </p>
                      </div>

                      <div className="flex gap-4 items-start group">
                        <div className="w-10 h-10 rounded-xl bg-slate-50 border border-slate-200 text-[#1a2b5c] flex items-center justify-center shrink-0 shadow-sm">
                          <HeartHandshake className="w-5 h-5 text-emerald-600" />
                        </div>
                        <p className="pt-0.5 text-xs sm:text-sm md:text-base font-normal text-slate-700 leading-relaxed">
                          Efforts are ongoing to support affected community members through welfare initiatives, awareness programs, community support activities, and <strong className="text-[#1a2b5c] font-extrabold">lawful assistance mechanisms</strong>.
                        </p>
                      </div>

                      <div className="flex gap-4 items-start group">
                        <div className="w-10 h-10 rounded-xl bg-slate-50 border border-slate-200 text-[#1a2b5c] flex items-center justify-center shrink-0 shadow-sm">
                          <Sparkles className="w-5 h-5 text-amber-600" />
                        </div>
                        <p className="pt-0.5 text-xs sm:text-sm md:text-base font-normal text-slate-700 leading-relaxed">
                          HCRS remains committed to helping members <strong className="text-[#1a2b5c] font-extrabold">rebuild confidence, stability, and opportunities</strong> through collective action.
                        </p>
                      </div>
                    </div>
                  </div>
 
                  {/* Registered Status Sub-Card */}
                  <div className="mt-8 pt-6 border-t border-slate-100 flex items-center gap-3.5">
                    <div className="w-11 h-11 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center border border-emerald-100 shrink-0 shadow-sm">
                      <ShieldCheck className="w-5 h-5 stroke-[2]" />
                    </div>
                    <div>
                      <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest leading-none">Kerala Division</p>
                      <p className="text-xs font-extrabold text-[#1a2b5c] uppercase tracking-wider mt-1.5">Registered Non-Profit</p>
                    </div>
                  </div>
                </div>
              </motion.div>
 
              {/* Right Column (lg:col-span-7): OUR MISSION & CARD MATRIX */}
              <motion.div 
                initial={{ opacity: 0, y: 15 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ duration: 0.5, delay: 0.1 }}
                className="lg:col-span-7 space-y-6"
              >
                <div className="bg-white border border-slate-200/80 p-8 md:p-10 rounded-3xl shadow-premium h-full flex flex-col justify-between">
                  <div className="space-y-6">
                    <div className="inline-flex items-center gap-2 bg-[#1a2b5c]/8 text-[#1a2b5c] px-4 py-2 rounded-full border border-[#1a2b5c]/15 max-w-full flex-wrap">
                      <Target className="w-4 h-4 shrink-0 stroke-[2.5]" />
                      <span className="font-black text-xs uppercase tracking-wider leading-snug break-words">Our Society Mission • ലക്ഷ്യങ്ങൾ</span>
                    </div>

                    <h2 className="text-xl sm:text-2xl font-black text-[#1a2b5c] tracking-tight uppercase leading-tight font-heading">
                      Our <span className="text-[#1a2b5c]">Mission</span>
                    </h2>
 
                    <p className="text-sm font-medium text-slate-400 leading-relaxed">
                      Our society works to restore trust and rebuild livelihoods through:
                    </p>
 
                    {/* Mission Core Focus Cards Matrix */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                      {[
                        {
                          title: "Community Welfare",
                          titleMl: "കമ്മ്യൂണിറ്റി ക്ഷേമം",
                          icon: Users,
                          iconColor: "text-[#1a2b5c]",
                          bgColor: "bg-slate-50/50 border-slate-200/65"
                        },
                        {
                          title: "Medical Assistance",
                          titleMl: "ചികിത്സാ സഹായം",
                          icon: Activity,
                          iconColor: "text-rose-600",
                          bgColor: "bg-slate-50/50 border-slate-200/65"
                        },
                        {
                          title: "Legal Awareness",
                          titleMl: "നിയമ ബോധവൽക്കരണം",
                          icon: Gavel,
                          iconColor: "text-amber-600",
                          bgColor: "bg-slate-50/50 border-slate-200/65"
                        },
                        {
                          title: "Social Support",
                          titleMl: "സാമൂഹിക പിന്തുണ",
                          icon: HeartHandshake,
                          iconColor: "text-emerald-600",
                          bgColor: "bg-slate-50/50 border-slate-200/65"
                        },
                        {
                          title: "Financial Guidance",
                          titleMl: "സാമ്പത്തിക മാർഗ്ഗനിർദ്ദേശം",
                          icon: Briefcase,
                          iconColor: "text-[#233875]",
                          bgColor: "bg-slate-50/50 border-slate-200/65"
                        }
                      ].map((item) => {
                        const Icon = item.icon;
                        return (
                          <div 
                            key={item.title}
                            className={`p-4 md:p-5 rounded-2xl border ${item.bgColor} flex flex-col justify-between transition-all duration-300 hover:border-[#233875]/30 hover:bg-white hover:shadow-premium cursor-default`}
                          >
                            <div className={`w-10 h-10 rounded-xl bg-white flex items-center justify-center shadow-sm border border-slate-100 shrink-0 mb-4`}>
                              <Icon className={`w-4 h-4 ${item.iconColor} stroke-[2]`} />
                            </div>
                            <div>
                              <h4 className="font-extrabold text-[#1a2b5c] text-xs leading-snug uppercase tracking-tight font-heading">
                                {item.title}
                              </h4>
                              <p className="text-[10px] text-slate-400 font-extrabold tracking-widest uppercase mt-1">
                                {item.titleMl}
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
 
                  {/* Special Attention Priority Segment */}
                  <div className="mt-8 pt-6 border-t border-slate-100">
                    <div className="bg-slate-50 border border-slate-200/80 rounded-2xl p-6 relative overflow-hidden flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
                      <div className="space-y-1.5 max-w-sm">
                        <div className="inline-flex items-center gap-1.5 text-[#c9a227] font-extrabold uppercase text-[10px] tracking-widest leading-none">
                          <BadgeAlert className="w-3.5 h-3.5 stroke-[2]" />
                          Special Attention segment
                        </div>
                        <p className="text-xs font-bold text-slate-500 leading-relaxed pt-1">
                          Our society pays a prioritized focus and active attention to:
                        </p>
                      </div>
 
                      {/* Pill list targeting priority members */}
                      <div className="grid grid-cols-2 gap-3 shrink-0 w-full sm:w-auto">
                        {[
                          { lbl: "Women", lblMl: "വനിതകൾ", icon: Heart },
                          { lbl: "Widows", lblMl: "വിധവകൾ", icon: Shield },
                          { lbl: "Senior Citizens", lblMl: "മുതിർന്ന പൗരന്മാർ", icon: Award },
                          { lbl: "Families", lblMl: "निരാലംബർ", icon: Users }
                        ].map((priority) => {
                          const PriIcon = priority.icon;
                          return (
                            <div 
                              key={priority.lbl}
                              className="bg-white px-4 py-3 rounded-xl border border-slate-200 flex items-center gap-3 shadow-sm shrink-0"
                            >
                              <PriIcon className="w-4 h-4 text-[#c9a227] shrink-0" />
                              <div>
                                <p className="font-extrabold text-[10px] text-slate-800 leading-none uppercase">{priority.lbl}</p>
                                <p className="text-[9px] font-bold text-slate-400 mt-1 uppercase tracking-wider">{priority.lblMl}</p>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
 
                </div>
              </motion.div>
 
            </div>

            {/* OUR KEY ACTIVITIES SECTION */}
            <section className="space-y-8 sm:space-y-10 max-w-6xl mx-auto pt-12 sm:pt-16 md:pt-20">
              <div className="text-center space-y-3.5 sm:space-y-4 font-sans">
                <div className="inline-flex items-center gap-2 bg-[#1a2b5c]/10 text-[#1a2b5c] px-4 py-2 rounded-full border border-[#1a2b5c]/20 shadow-xs max-w-full flex-wrap justify-center">
                  <Activity className="w-4 h-4 text-[#c9a227] shrink-0 stroke-[2.5]" />
                  <span className="font-black text-xs uppercase tracking-wider leading-snug break-words text-center">Operational Focus • പ്രധാന പ്രവർത്തനങ്ങൾ</span>
                </div>
                <h2 className="text-2xl sm:text-3xl font-black text-[#1a2b5c] uppercase tracking-tight font-heading px-2 leading-tight">
                  Our Key <span className="text-[#c9a227]">Activities</span>
                </h2>
                <p className="text-slate-700 font-medium text-xs md:text-sm max-w-xl mx-auto px-4 sm:px-6">
                  We are actively engaged in structured initiatives and programs to restore the community.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
                {/* Card 1 */}
                <div 
                  className="bg-white border border-slate-200 rounded-3xl p-8 shadow-premium flex flex-col justify-between relative overflow-hidden group transition-all duration-300 text-left hover:-translate-y-1 hover:border-[#1a2b5c]/25 hover:shadow-projected"
                >
                  <div className="space-y-5">
                    <div className="w-12 h-12 rounded-xl bg-[#1a2b5c]/8 border border-[#1a2b5c]/15 text-[#1a2b5c] flex items-center justify-center shadow-sm">
                      <IdCard className="w-5 h-5 stroke-[2]" />
                    </div>
                    <h3 className="text-lg font-extrabold text-[#1a2b5c] uppercase tracking-tight font-heading">
                      Membership Campaigns
                    </h3>
                    <p className="text-slate-700 font-normal text-xs sm:text-sm leading-relaxed">
                      HCRS Membership Campaigns unite members and supporters for welfare, awareness, revival initiatives, and community participation.
                    </p>
                  </div>
                  <div className="pt-6 border-t border-slate-100 mt-6 flex items-center justify-between text-[#1a2b5c]">
                    <span className="text-[10px] sm:text-[11px] font-black uppercase tracking-widest text-slate-600">Uniting Members</span>
                    <span className="w-2.5 h-2.5 rounded-full bg-[#1a2b5c]" />
                  </div>
                </div>

                {/* Card 2 */}
                <div 
                  className="bg-white border border-slate-200 rounded-3xl p-8 shadow-premium flex flex-col justify-between relative overflow-hidden group transition-all duration-300 text-left hover:-translate-y-1 hover:border-[#c9a227]/25 hover:shadow-projected"
                >
                  <div className="space-y-5">
                    <div className="w-12 h-12 rounded-xl bg-[#c9a227]/8 border border-[#c9a227]/15 text-[#c9a227] flex items-center justify-center shadow-sm">
                      <HeartHandshake className="w-5 h-5 stroke-[2]" />
                    </div>
                    <h3 className="text-lg font-extrabold text-[#1a2b5c] uppercase tracking-tight font-heading">
                      Welfare Activities
                    </h3>
                    <p className="text-slate-700 font-normal text-xs sm:text-sm leading-relaxed">
                      Supporting members through welfare programs, awareness campaigns, and compassionate assistance initiatives.
                    </p>
                  </div>
                  <div className="pt-6 border-t border-slate-100 mt-6 flex items-center justify-between text-[#c9a227]">
                    <span className="text-[10px] sm:text-[11px] font-black uppercase tracking-widest text-slate-600">Active Relief</span>
                    <span className="w-2.5 h-2.5 rounded-full bg-[#c9a227]" />
                  </div>
                </div>

                {/* Card 3 */}
                <div 
                  className="bg-white border border-slate-200 rounded-3xl p-8 shadow-premium flex flex-col justify-between relative overflow-hidden group transition-all duration-300 text-left hover:-translate-y-1 hover:border-[#233875]/25 hover:shadow-projected"
                >
                  <div className="space-y-5">
                    <div className="w-12 h-12 rounded-xl bg-[#233875]/8 border border-[#233875]/15 text-[#233875] flex items-center justify-center shadow-sm">
                      <Coins className="w-5 h-5 stroke-[2]" />
                    </div>
                    <h3 className="text-lg font-extrabold text-[#1a2b5c] uppercase tracking-tight font-heading">
                      Financial Support
                    </h3>
                    <p className="text-slate-700 font-normal text-xs sm:text-sm leading-relaxed">
                      Providing support initiatives for education, medical needs, emergencies, and livelihood recovery efforts.
                    </p>
                  </div>
                  <div className="pt-6 border-t border-slate-100 mt-6 flex items-center justify-between text-[#233875]">
                    <span className="text-[10px] sm:text-[11px] font-black uppercase tracking-widest text-slate-600">Essential Recovery</span>
                    <span className="w-2.5 h-2.5 rounded-full bg-[#233875]" />
                  </div>
                </div>
              </div>

              {/* Dynamic Galleries Preview Section */}
              <div className="space-y-8 pt-8 font-sans">
                {[
                  {
                    category: 'Membership Campaigns',
                    title: 'Membership Campaigns Archive',
                    desc: 'Sneak peek into physical membership campaigns, active recruitment zones, and community interactions.',
                    icon: <IdCard className="w-5 h-5 text-[#1a2b5c]" />,
                    bgColor: 'bg-white',
                    btnColor: 'text-[#1a2b5c] hover:bg-slate-100 border-slate-200'
                  },
                  {
                    category: 'Welfare Activities',
                    title: 'Welfare Activities Photo Grid',
                    desc: 'Capturing moments of direct relief campaigns, compassionate delivery work, and home visits.',
                    icon: <HeartHandshake className="w-5 h-5 text-[#c9a227]" />,
                    bgColor: 'bg-white',
                    btnColor: 'text-[#c9a227] hover:bg-slate-100 border-slate-200'
                  },
                  {
                    category: 'Financial Support',
                    title: 'Financial Support & Activity Gallery',
                    desc: 'Transparency and active record checking of educational support, emergency medical disbursements.',
                    icon: <Coins className="w-5 h-5 text-[#233875]" />,
                    bgColor: 'bg-white',
                    btnColor: 'text-[#233875] hover:bg-slate-100 border-slate-200'
                  }
                ].map((act) => {
                  const sectionImages = gallery.filter(img => img.category === act.category).slice(0, 6);
                  return (
                    <div 
                      key={act.category} 
                      className="p-6 md:p-8 rounded-3xl border border-slate-200/65 bg-white shadow-premium text-left space-y-6"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 rounded-[6px] bg-white shadow-sm border border-slate-200 flex items-center justify-center shrink-0">
                            {act.icon}
                          </div>
                          <div>
                            <h3 className="text-base font-semibold text-slate-900 uppercase tracking-tight">{act.title}</h3>
                            <p className="text-[11px] text-slate-500 font-normal">{act.desc}</p>
                          </div>
                        </div>

                        <Button 
                          onClick={onGalleryClick}
                          className={`rounded-[10px] h-9 text-[10px] font-semibold uppercase tracking-wider px-4 bg-white border border-slate-200 shadow-sm transition-all ${act.btnColor}`}
                        >
                          View All Photos
                          <ChevronRight className="w-3.5 h-3.5 ml-1" />
                        </Button>
                      </div>

                      {sectionImages.length > 0 ? (
                        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 animate-fade-in">
                          {sectionImages.map((img, i) => (
                            <motion.div
                              key={img.url + i}
                              whileHover={{ y: -3 }}
                              onClick={onGalleryClick}
                              className="aspect-square bg-slate-100 border border-slate-200 rounded-[8px] overflow-hidden relative cursor-pointer group shadow-sm"
                            >
                              <img 
                                src={normalizeImageUrl(img.url)} 
                                alt={img.title} 
                                className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                                referrerPolicy="no-referrer"
                                onError={(e) => {
                                  const target = e.currentTarget;
                                  if (!target.dataset.retried) {
                                    target.dataset.retried = 'true';
                                    target.src = getProxiedImageUrl(img.url);
                                  }
                                }}
                              />
                              <div className="absolute inset-0 bg-[#222222]/40 opacity-0 group-hover:opacity-100 transition-opacity duration-350 flex items-end p-2.5 backdrop-blur-[1px]">
                                <p className="text-[9px] font-bold text-white uppercase tracking-tight line-clamp-2 leading-tight">
                                  {img.title}
                                </p>
                              </div>
                            </motion.div>
                          ))}
                        </div>
                      ) : (
                        <div className="py-8 bg-white border border-dashed border-slate-200 rounded-[8px] flex flex-col items-center justify-center text-center">
                          <ImageIcon className="w-8 h-8 text-slate-300 mb-2" />
                          <p className="text-[10px] uppercase font-bold tracking-widest text-slate-400">Preview Gallery Empty</p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            {/* OUR JOURNEY SECTION */}
            <section className="space-y-8 sm:space-y-12 max-w-5xl mx-auto pt-12 sm:pt-16 md:pt-20 pb-8 sm:pb-10">
              <div className="text-center space-y-3 sm:space-y-4 font-sans">
                <div className="inline-flex items-center gap-2 bg-amber-500/10 text-amber-900 px-4 py-2 rounded-full border border-amber-400/30 shadow-xs max-w-full flex-wrap justify-center">
                  <Compass className="w-4 h-4 text-amber-600 shrink-0 stroke-[2.5]" />
                  <span className="font-black text-xs uppercase tracking-wider leading-snug break-words text-center">The Timeline • ചരിത്രവഴി</span>
                </div>
                <h2 className="text-2xl sm:text-3xl font-black text-[#1a2b5c] uppercase tracking-tight px-2 leading-tight">
                  Our <span className="text-[#c9a227]">Journey</span>
                </h2>
                <p className="text-slate-700 font-normal text-xs md:text-sm max-w-xl mx-auto px-4 sm:px-6">
                  A timeline tracking our establishment, unity, and dedicated ongoing community efforts.
                </p>
              </div>

              {/* Timeline graphic wrapper */}
              <div className="relative border-l-2 border-slate-700 ml-4 md:ml-32 space-y-12 text-left">
                {/* Milestone 1 */}
                <div className="relative pl-8 sm:pl-12 group">
                  {/* Flat Professional Node */}
                  <div className="absolute -left-[9px] top-2 w-4 h-4 rounded-full bg-white border-4 border-[#c9a227] shadow-sm group-hover:scale-110 transition-transform" />
                  
                  {/* Content Row */}
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start font-sans">
                    {/* Year/Signpost (Left alignment offset) */}
                    <div className="md:col-span-3 -ml-4 md:-ml-40 md:text-right pr-0 md:pr-10">
                      <span className="inline-block bg-amber-500/10 text-amber-400 font-bold text-xs px-3.5 py-1.5 rounded-full border border-amber-500/20 shadow-sm uppercase tracking-wider">
                        2025 • ESTD
                      </span>
                    </div>
                    {/* Card container */}
                    <div className="md:col-span-9 bg-white border border-slate-200 p-6 md:p-8 rounded-[10px] shadow-sm hover:border-[#c9a227]/40 transition-all duration-200">
                      <h3 className="text-lg md:text-xl font-semibold text-slate-900 uppercase tracking-tight mb-2 flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-[#c9a227]" />
                        Foundation In Thrissur
                      </h3>
                      <p className="text-slate-700 font-normal text-xs sm:text-sm md:text-base leading-relaxed">
                        The Highrich Community Revival Society (HCRS) was formed in 2025 in Thrissur, Kerala.
                      </p>
                    </div>
                  </div>
                </div>

                {/* Milestone 2 */}
                <div className="relative pl-8 sm:pl-12 group">
                  {/* Flat Professional Node */}
                  <div className="absolute -left-[9px] top-2 w-4 h-4 rounded-full bg-white border-4 border-[#1a2b5c] shadow-sm group-hover:scale-110 transition-transform" />
                  
                  {/* Content Row */}
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start font-sans">
                    {/* Year/Signpost */}
                    <div className="md:col-span-3 -ml-4 md:-ml-40 md:text-right pr-0 md:pr-10">
                      <span className="inline-block bg-blue-500/10 text-blue-300 font-bold text-xs px-3.5 py-1.5 rounded-full border border-blue-500/20 shadow-sm uppercase tracking-wider">
                        OUR FOCUS
                      </span>
                    </div>
                    {/* Card container */}
                    <div className="md:col-span-9 bg-white border border-slate-200 p-6 md:p-8 rounded-[10px] shadow-sm hover:border-[#1a2b5c]/40 transition-all duration-200">
                      <h3 className="text-lg md:text-xl font-semibold text-slate-900 uppercase tracking-tight mb-2 flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-[#1a2b5c]" />
                        Unity & Welfare Mobilization
                      </h3>
                      <p className="text-slate-700 font-normal text-xs sm:text-sm md:text-base leading-relaxed">
                        The organization was established to unite members, promote community welfare, and provide support initiatives during difficult circumstances.
                      </p>
                    </div>
                  </div>
                </div>

                {/* Milestone 3 */}
                <div className="relative pl-8 sm:pl-12 group">
                  {/* Flat Professional Node */}
                  <div className="absolute -left-[9px] top-2 w-4 h-4 rounded-full bg-white border-4 border-emerald-600 shadow-sm group-hover:scale-110 transition-transform" />
                  
                  {/* Content Row */}
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start font-sans">
                    {/* Year/Signpost */}
                    <div className="md:col-span-3 -ml-4 md:-ml-40 md:text-right pr-0 md:pr-10">
                      <span className="inline-block bg-emerald-500/10 text-emerald-400 font-bold text-xs px-3.5 py-1.5 rounded-full border border-emerald-500/20 shadow-sm uppercase tracking-wider">
                        ONGOING
                      </span>
                    </div>
                    {/* Card container */}
                    <div className="md:col-span-9 bg-white border border-slate-200 p-6 md:p-8 rounded-[10px] shadow-sm hover:border-emerald-500/40 transition-all duration-200">
                      <h3 className="text-lg md:text-xl font-semibold text-slate-900 uppercase tracking-tight mb-2 flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-emerald-600" />
                        Continuous Support Platform
                      </h3>
                      <p className="text-slate-700 font-normal text-xs sm:text-sm md:text-base leading-relaxed">
                        Today HCRS continues to serve as a platform for awareness, welfare, support, and community engagement.
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {/* OUR VISION & FOCUS AREAS SECTION */}
            <section className="space-y-8 sm:space-y-12 max-w-6xl mx-auto pt-12 sm:pt-16 md:pt-20">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch font-sans">
                {/* OUR VISION (Left 5-cols) */}
                <motion.div 
                  initial={{ opacity: 0, scale: 0.98 }}
                  whileInView={{ opacity: 1, scale: 1 }}
                  viewport={{ once: true }}
                  transition={{ duration: 0.4 }}
                  className="lg:col-span-5 relative bg-[#1a2b5c] rounded-[10px] p-8 md:p-10 shadow-sm flex flex-col justify-between overflow-hidden text-left"
                >
                  <div className="absolute -left-16 -bottom-16 w-48 h-48 bg-white/5 rounded-full blur-3xl pointer-events-none max-md:hidden" />

                  <div className="space-y-6 relative max-w-sm font-sans text-white">
                    <div className="inline-flex items-center gap-2 bg-white/10 text-white px-4 py-2 rounded-[4px] border border-white/20 max-w-full flex-wrap">
                      <Eye className="w-4 h-4 text-white shrink-0 stroke-[2.5]" />
                      <span className="font-black text-xs uppercase tracking-wider text-slate-100 leading-snug break-words">Our society Vision • ദർശനം</span>
                    </div>

                    <h2 className="text-xl sm:text-2xl font-bold text-white tracking-tight uppercase leading-tight">
                      Our <span className="text-white">Vision</span>
                    </h2>

                    <p className="text-slate-100 font-normal text-sm leading-relaxed pt-2">
                      To build empowered communities where every individual enjoys dignity, support, opportunity, and access to essential resources.
                    </p>
                  </div>

                  <div className="pt-8 border-t border-white/15 mt-8 flex items-center gap-4 relative">
                    <div className="w-11 h-11 rounded-[6px] bg-white/10 text-white flex items-center justify-center border border-white/20 shrink-0">
                      <Sparkles className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="text-white text-xs font-semibold uppercase tracking-wider">Empowerment First</h4>
                      <p className="text-[10px] text-slate-300 font-normal tracking-wide mt-0.5">Dignity • Opportunity • Support</p>
                    </div>
                  </div>
                </motion.div>

                {/* FOCUS AREAS (Right 7-cols) */}
                <motion.div 
                  initial={{ opacity: 0, y: 15 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true }}
                  transition={{ duration: 0.4, delay: 0.05 }}
                  className="lg:col-span-7 bg-white border border-slate-200 p-8 md:p-10 rounded-[10px] shadow-sm flex flex-col justify-between text-left"
                >
                  <div className="space-y-6">
                    <div className="inline-flex items-center gap-2 bg-[#1a2b5c]/8 text-[#1a2b5c] px-4 py-2 rounded-[4px] border border-[#1a2b5c]/15 max-w-full flex-wrap">
                      <Target className="w-4 h-4 text-[#1a2b5c] shrink-0 stroke-[2.5]" />
                      <span className="font-black text-xs uppercase tracking-wider leading-snug break-words">Social Pillars • സുപ്രധാന ലക്ഷ്യങ്ങൾ</span>
                    </div>

                    <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight uppercase leading-tight">
                      Focus <span className="text-[#1a2b5c]">Areas</span>
                    </h2>

                    <p className="text-slate-700 font-medium text-xs sm:text-sm md:text-base leading-relaxed">
                      We focus on critical development blocks to foster societal health and security.
                    </p>

                    <div className="flex flex-col gap-4 pt-2 font-sans">
                      {[
                        {
                          num: 1,
                          title: "Social Welfare",
                          titleMl: "സാമൂഹിക ക്ഷേമം",
                          desc: "Supporting health, education, and livelihood initiatives.",
                          icon: Heart,
                          tabColor: "bg-[#c9a227]",
                          numColor: "text-[#c9a227]",
                          iconColor: "text-[#c9a227]",
                        },
                        {
                          num: 2,
                          title: "Women & Youth Development",
                          titleMl: "സ്ത്രീ-യുവജന ക്ഷേമം",
                          desc: "Encouraging participation, empowerment, and leadership.",
                          icon: Users,
                          tabColor: "bg-[#1a2b5c]",
                          numColor: "text-[#1a2b5c]",
                          iconColor: "text-[#1a2b5c]",
                        },
                        {
                          num: 3,
                          title: "Community Support",
                          titleMl: "കമ്മ्युनिटी പിന്തുണ",
                          desc: "Building stronger support networks and crisis response structures.",
                          icon: HeartHandshake,
                          tabColor: "bg-[#233875]",
                          numColor: "text-[#233875]",
                          iconColor: "text-[#233875]",
                        },
                        {
                          num: 4,
                          title: "Awareness Programs",
                          titleMl: "ബോധവൽക്കരണം",
                          desc: "Promoting education, legal orientation, and information sharing.",
                          icon: Compass,
                          tabColor: "bg-[#0D9488]",
                          numColor: "text-[#0D9488]",
                          iconColor: "text-[#0D9488]",
                        }
                      ].map((area) => {
                        const AreaIcon = area.icon;
                        return (
                          <div 
                            key={area.title} 
                            className="bg-white border border-slate-200/90 rounded-xl shadow-sm hover:shadow-md transition-all duration-200 flex items-stretch overflow-hidden relative min-h-[90px]"
                          >
                            {/* Left Badge/Pill Container - inspired by Reference #7 */}
                            <div className="w-16 shrink-0 flex items-center justify-center relative bg-slate-50 border-r border-slate-100">
                              {/* Vertical Color Tab Accent */}
                              <div className={`absolute left-0 top-0 bottom-0 w-1.5 ${area.tabColor}`} />
                              {/* Number Circle */}
                              <div className={`w-9 h-9 rounded-full ${area.tabColor} flex items-center justify-center shadow-sm text-white font-extrabold text-xs`}>
                                {area.num}
                              </div>
                            </div>

                            {/* Main Card Content */}
                            <div className="flex-1 p-4 pr-12 flex flex-col justify-center text-left">
                              <div className="flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-2">
                                <h4 className="text-slate-900 font-bold text-xs md:text-sm uppercase tracking-wide leading-tight">
                                  {area.title}
                                </h4>
                                <span className="text-[10px] text-[#c9a227] font-bold uppercase tracking-wider hidden sm:inline">•</span>
                                <span className="text-[10px] sm:text-[11px] text-slate-700 font-bold uppercase tracking-wider">
                                  {area.titleMl}
                                </span>
                              </div>
                              <p className="text-slate-700 text-xs sm:text-sm font-normal leading-relaxed pt-1">{area.desc}</p>
                            </div>

                            {/* Right Icon - inspired by Reference #7 */}
                            <div className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-300">
                              <AreaIcon className="w-5 h-5 stroke-[1.5]" />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </motion.div>
              </div>
            </section>

            {/* OUR STATE & DISTRICT COMMITTEES SECTION */}
            <section className="space-y-8 max-w-6xl mx-auto pt-12 sm:pt-16 md:pt-20">
              <div className="text-center space-y-3 sm:space-y-4">
                <div className="inline-flex items-center gap-2 bg-[#1a2b5c]/10 text-[#1a2b5c] px-4 py-2 rounded-full border border-[#1a2b5c]/20 shadow-xs max-w-full flex-wrap justify-center">
                  <Network className="w-4 h-4 text-[#c9a227] shrink-0 stroke-[2.5]" />
                  <span className="font-black text-xs uppercase tracking-wider leading-snug break-words text-center">Organizational leadership • കമ്മിറ്റികൾ</span>
                </div>
                <h2 className="text-2xl sm:text-3xl font-black text-[#1a2b5c] uppercase tracking-tight px-2 leading-tight">
                  HCRS Committee <span className="text-[#c9a227]">Members</span>
                </h2>
                <p className="text-slate-700 font-normal text-xs md:text-sm max-w-xl mx-auto px-4 sm:px-6">
                  സംസ്ഥാന, ജില്ലാ, മണ്ഡലം തലങ്ങളിലെ ഞങ്ങളുടെ നേതൃത്വ നിരയും ഭാരവാഹികളും താഴെ കാണാം.
                </p>
              </div>

              {/* Committee Tabs */}
              <div className="flex flex-col items-center gap-6">
                <div className="bg-white/10 p-1.5 rounded-2xl flex items-center justify-between gap-1.5 w-full max-w-lg border border-white/15 backdrop-blur-md shadow-lg">
                  <button
                    onClick={() => setActiveCommTab('state')}
                    className={`flex-1 py-3 text-xs font-black uppercase tracking-wider rounded-xl transition-all cursor-pointer ${
                      activeCommTab === 'state'
                        ? 'bg-[#c9a227] text-slate-950 font-black shadow-md font-sans'
                        : 'text-slate-300 hover:text-white hover:bg-white/5'
                    }`}
                  >
                    State <span className="block text-[9px] font-bold mt-0.5 normal-case opacity-90 label-text">സംസ്ഥാന സമിതി</span>
                  </button>
                  <button
                    onClick={() => setActiveCommTab('district')}
                    className={`flex-1 py-3 text-xs font-black uppercase tracking-wider rounded-xl transition-all cursor-pointer ${
                      activeCommTab === 'district'
                        ? 'bg-[#c9a227] text-slate-950 font-black shadow-md font-sans'
                        : 'text-slate-300 hover:text-white hover:bg-white/5'
                    }`}
                  >
                    District <span className="block text-[9px] font-bold mt-0.5 normal-case opacity-90 label-text">ജില്ലാ കമ്മിറ്റികൾ</span>
                  </button>
                  <button
                    onClick={() => setActiveCommTab('mandalam')}
                    className={`flex-1 py-3 text-xs font-black uppercase tracking-wider rounded-xl transition-all cursor-pointer ${
                      activeCommTab === 'mandalam'
                        ? 'bg-[#c9a227] text-slate-950 font-black shadow-md font-sans'
                        : 'text-slate-300 hover:text-white hover:bg-white/5'
                    }`}
                  >
                    Mandalam <span className="block text-[9px] font-bold mt-0.5 normal-case opacity-90 label-text">മണ്ഡലം കമ്മിറ്റികൾ</span>
                  </button>
                </div>

                {/* District Selector (visible for District & Mandalam committees) */}
                {activeCommTab !== 'state' && (
                  <div className="w-full max-w-md space-y-2">
                    <label className="text-[10px] font-black uppercase tracking-widest text-slate-400 block text-center">Select District (ജില്ല തിരഞ്ഞെടുക്കുക)</label>
                    <div className="relative">
                      <select
                        value={selectedCommDistrict}
                        onChange={(e) => setSelectedCommDistrict(e.target.value)}
                        className="w-full h-11 px-4 pr-10 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-800 shadow-sm appearance-none outline-none focus:border-[#1a2b5c]/30 focus:ring-1 focus:ring-[#1a2b5c]/10 transition-all cursor-pointer"
                      >
                        {DISTRICTS.map(d => (
                          <option key={d.code} value={d.code}>
                            {d.name === 'Kasaragod' ? 'Kasaragod (കാസർകോട്)' : 
                             d.name === 'Kannur' ? 'Kannur (കണ്ണൂർ)' : 
                             d.name === 'Wayanad' ? 'Wayanad (വയനാട്)' : 
                             d.name === 'Kozhikode' ? 'Kozhikode (കോഴിക്കോട്)' : 
                             d.name === 'Malappuram' ? 'Malappuram (മലപ്പുറം)' : 
                             d.name === 'Palakkad' ? 'Palakkad (പാലക്കാട്)' : 
                             d.name === 'Thrissur' ? 'Thrissur (തൃശ്ശൂർ)' : 
                             d.name === 'Ernakulam' ? 'Ernakulam (എറണാകുളം)' : 
                             d.name === 'Idukki' ? 'Idukki (ഇടുക്കി)' : 
                             d.name === 'Kottayam' ? 'Kottayam (കോട്ടയം)' : 
                             d.name === 'Alappuzha' ? 'Alappuzha (ആലപ്പുഴ)' : 
                             d.name === 'Pathanamthitta' ? 'Pathanamthitta (പത്തനംതിട്ട)' : 
                             d.name === 'Kollam' ? 'Kollam (കൊല്ലം)' : 
                             d.name === 'Thiruvananthapuram' ? 'Thiruvananthapuram (തിരുവനന്തപുരം)' : d.name}
                          </option>
                        ))}
                      </select>
                      <div className="absolute inset-y-0 right-3 flex items-center pointer-events-none text-slate-400">
                        <ChevronRight className="w-4 h-4 rotate-90" />
                      </div>
                    </div>
                  </div>
                )}

                {/* Render Members */}
                <div className="w-full pt-4">
                  {(() => {
                    const filtered = committeeMembers.filter(m => {
                      if (activeCommTab === 'state') return m.level === 'state';
                      if (activeCommTab === 'district') return m.level === 'district' && m.district === selectedCommDistrict;
                      if (activeCommTab === 'mandalam') return m.level === 'mandalam' && m.district === selectedCommDistrict;
                      return false;
                    });

                    if (filtered.length === 0) {
                      return (
                        <div className="py-16 px-4 bg-slate-50 border border-slate-200/60 rounded-[24px] text-center max-w-xl mx-auto space-y-2">
                          <Users className="w-10 h-10 text-slate-400 mx-auto" />
                          <h4 className="text-sm font-bold text-slate-800">കൂടുതൽ വിവരങ്ങൾ ഉടൻ ലഭ്യമാകും!</h4>
                          <p className="text-xs text-slate-500 font-medium leading-relaxed">
                            ഭാരവാഹികളുടെ വിവരങ്ങൾ മെയിൻ അഡ്മിൻ പാനലിൽ നിന്നും അപ്‌ലോഡ് ചെയ്യുന്നതിനനുസരിച്ചു് ഇവിടെ പ്രദർശിപ്പിക്കുന്നതാണ്.
                          </p>
                        </div>
                      );
                    }

                    const getCategoryForMember = (m: CommitteeMember) => {
                      const des = (m.designation || '').toLowerCase();
                      const desMl = (m.designationMl || '').toLowerCase();
                      
                      const isSecond = des.includes('vice') || des.includes('joint') || des.includes('assistant') ||
                                       desMl.includes('വൈസ്') || desMl.includes('ജോയിന്റ്') || desMl.includes('ജോയന്റ്') || desMl.includes('ജോയിൻ') || desMl.includes('അസിസ്റ്റന്റ്');
                                       
                      if (isSecond) {
                        return 'second';
                      }
                      
                      const isMain = des.includes('president') || des.includes('secretary') || des.includes('treasurer') || 
                                     desMl.includes('പ്രസിഡന്റ്') || desMl.includes('പ്രസിഡണ്ട്') || desMl.includes('സെക്രട്ടറി') || desMl.includes('ട്രഷറർ') || desMl.includes('ട്രഷറര്');
                                     
                      if (isMain) {
                        return 'main';
                      }
                      
                      return 'executive';
                    };

                    const categorized = filtered.reduce((acc, m) => {
                      const cat = getCategoryForMember(m);
                      acc[cat].push(m);
                      return acc;
                    }, { main: [] as CommitteeMember[], second: [] as CommitteeMember[], executive: [] as CommitteeMember[] });

                    // Support district & mandalam single large poster representation
                    const posterMember = filtered.find(m => m.designation === 'Poster');
                    if (activeCommTab !== 'state') {
                      if (posterMember) {
                        return (
                          <div className="max-w-4xl mx-auto space-y-4">
                            <motion.div
                              initial={{ opacity: 0, y: 15 }}
                              animate={{ opacity: 1, y: 0 }}
                              transition={{ duration: 0.3 }}
                              className="bg-white border border-slate-200 p-3 rounded-[24px] shadow-sm overflow-hidden flex flex-col items-center"
                            >
                              <img
                                src={posterMember.imageUrl}
                                alt={posterMember.nameMl || posterMember.name}
                                className="w-full h-auto rounded-[18px] object-contain max-h-[850px] shadow-sm transition-transform hover:scale-[1.01]"
                                referrerPolicy="no-referrer"
                                onError={(e) => {
                                  (e.target as HTMLImageElement).src = 'https://i.ibb.co/My4KQNbH/1000072034-removebg-preview-1.png';
                                }}
                              />
                              {posterMember.nameMl && (
                                <p className="mt-4 text-sm font-black text-[#1a2b5c] uppercase tracking-wider malayalam-text text-center">
                                  {posterMember.nameMl}
                                </p>
                              )}
                            </motion.div>
                          </div>
                        );
                      } else {
                        return (
                          <div className="py-16 px-4 bg-slate-50 border border-slate-200/60 rounded-[24px] text-center max-w-xl mx-auto space-y-2">
                            <Users className="w-10 h-10 text-slate-400 mx-auto" />
                            <h4 className="text-sm font-bold text-slate-800">പോസ്റ്റർ ലഭ്യമല്ല! (Poster Not Available)</h4>
                            <p className="text-xs text-slate-500 font-medium leading-relaxed">
                              ഈ കമ്മിറ്റിയുടെ വിവരങ്ങൾ അടങ്ങുന്ന സിംഗിൾ ഇമേജ് പോസ്റ്റർ അഡ്മിൻ പാനലിൽ നിന്നും അപ്‌ലോഡ് ചെയ്തിട്ടില്ല.
                            </p>
                          </div>
                        );
                      }
                    }

                    const isVicePresident = (m: CommitteeMember) => {
                      const des = (m.designation || '').toLowerCase();
                      const desMl = (m.designationMl || '').toLowerCase();
                      return des.includes('vice') || desMl.includes('വൈസ്');
                    };

                    const isJointSecretary = (m: CommitteeMember) => {
                      const des = (m.designation || '').toLowerCase();
                      const desMl = (m.designationMl || '').toLowerCase();
                      return des.includes('joint') || desMl.includes('ജോയിന്റ്') || desMl.includes('ജോയന്റ്') || desMl.includes('ജോയിൻ');
                    };

                    const vicePresidents = categorized.second.filter(isVicePresident);
                    const jointSecretaries = categorized.second.filter(isJointSecretary);
                    const otherSecond = categorized.second.filter(m => !isVicePresident(m) && !isJointSecretary(m));

                    const renderMemberCard = (m: CommitteeMember) => (
                      <motion.div
                        key={m.id}
                        initial={{ opacity: 0, scale: 0.95 }}
                        animate={{ opacity: 1, scale: 1 }}
                        transition={{ duration: 0.25 }}
                        className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-sm hover:shadow-md transition-all flex items-center gap-4 text-left group relative"
                      >
                        <div className="w-14 h-14 rounded-full overflow-hidden border-2 border-[#1a2b5c]/10 bg-slate-50 shadow-sm shrink-0 transition-transform duration-300 group-hover:scale-105">
                          <img
                            src={m.imageUrl || 'https://i.ibb.co/My4KQNbH/1000072034-removebg-preview-1.png'}
                            alt={m.name}
                            className="w-full h-full object-cover"
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              (e.target as HTMLImageElement).src = 'https://i.ibb.co/My4KQNbH/1000072034-removebg-preview-1.png';
                            }}
                          />
                        </div>

                        <div className="space-y-0.5 overflow-hidden">
                          <h3 className="font-bold text-slate-800 text-xs md:text-sm tracking-tight leading-snug truncate">
                            {m.name}
                          </h3>
                          {m.nameMl && (
                            <p className="text-[10px] font-bold text-slate-400 leading-none malayalam-text truncate">
                              {m.nameMl}
                            </p>
                          )}

                          <p className="text-[10px] text-[#c9a227] font-black uppercase tracking-wider pt-0.5 truncate">
                            {m.designationMl || m.designation}
                          </p>
                        </div>
                      </motion.div>
                    );

                    return (
                      <div className="space-y-12 w-full text-left font-sans">
                        {/* 1. TOP TIER LEADERSHIP (PRESIDENT, SECRETARY, TREASURER) WITH SLIGHTLY LARGER PHOTOS */}
                        {categorized.main.length > 0 && (
                          <div className="space-y-6 w-full">
                            <div className="flex items-center gap-3 border-b border-amber-100 pb-3 justify-center">
                              <div className="w-2.5 h-2.5 rounded-full bg-amber-500 animate-pulse"></div>
                              <h3 className="font-black text-xs text-slate-800 uppercase tracking-wider text-center">
                                സംസ്ഥാന പ്രധാന ഭാരവാഹികൾ
                                <span className="block text-[8px] text-slate-400 font-mono tracking-widest uppercase mt-0.5 font-bold">State Leaders</span>
                              </h3>
                            </div>
                            
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-4xl mx-auto justify-center">
                              {categorized.main.map((m) => (
                                <motion.div
                                  key={m.id}
                                  initial={{ opacity: 0, y: 15 }}
                                  animate={{ opacity: 1, y: 0 }}
                                  transition={{ duration: 0.3 }}
                                  className="bg-white border border-amber-200/60 rounded-[24px] p-6 shadow-xs hover:shadow-md transition-all flex flex-col items-center text-center group relative overflow-hidden"
                                >
                                  <div className="absolute top-0 left-0 right-0 h-1 bg-amber-500/80" />
                                  
                                  {/* LARGER PHOTOS AS SPECIFIED BY THE USER */}
                                  <div className="w-24 h-24 md:w-28 md:h-28 rounded-full overflow-hidden border-4 border-amber-500/10 bg-slate-50 shadow-sm mb-4 transition-transform duration-300 group-hover:scale-105 shrink-0">
                                    <img
                                      src={m.imageUrl || 'https://i.ibb.co/My4KQNbH/1000072034-removebg-preview-1.png'}
                                      alt={m.name}
                                      className="w-full h-full object-cover"
                                      referrerPolicy="no-referrer"
                                      onError={(e) => {
                                        (e.target as HTMLImageElement).src = 'https://i.ibb.co/My4KQNbH/1000072034-removebg-preview-1.png';
                                      }}
                                    />
                                  </div>
                                  
                                  <div className="space-y-1 w-full">
                                    <h3 className="font-bold text-slate-800 text-sm md:text-base tracking-tight leading-snug">
                                      {m.name}
                                    </h3>
                                    {m.nameMl && (
                                      <p className="text-xs font-bold text-slate-400 leading-none malayalam-text">
                                        {m.nameMl}
                                      </p>
                                    )}
                                    <div className="pt-2">
                                      <span className="inline-flex px-3 py-0.5 rounded-full text-[9px] font-black uppercase bg-amber-50 text-amber-700 border border-amber-200/50 tracking-wider">
                                        {m.designationMl || m.designation}
                                      </span>
                                    </div>
                                  </div>
                                </motion.div>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* 2. VICE PRESIDENTS & JOINT SECRETARIES */}
                        {(vicePresidents.length > 0 || jointSecretaries.length > 0 || otherSecond.length > 0) && (
                          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 w-full items-start">
                            {/* VICE PRESIDENTS */}
                            {vicePresidents.length > 0 && (
                              <div className="space-y-4 bg-slate-50/50 p-5 rounded-[22px] border border-slate-200/40">
                                <div className="flex items-center justify-between border-b border-indigo-100 pb-3 mb-2 shrink-0">
                                  <div className="flex items-center gap-2">
                                    <div className="w-2 h-2 rounded-full bg-blue-500 animate-pulse"></div>
                                    <h3 className="font-black text-[11px] text-slate-700 uppercase tracking-wider">
                                      വൈസ് പ്രസിഡന്റുമാർ
                                      <span className="block text-[8px] text-slate-400 font-mono tracking-widest uppercase mt-0.5 font-bold">Vice Presidents (Max 2)</span>
                                    </h3>
                                  </div>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                  {vicePresidents.map((m) => renderMemberCard(m))}
                                </div>
                              </div>
                            )}

                            {/* JOINT SECRETARIES */}
                            {jointSecretaries.length > 0 && (
                              <div className="space-y-4 bg-slate-50/50 p-5 rounded-[22px] border border-slate-200/40">
                                <div className="flex items-center justify-between border-b border-indigo-100 pb-3 mb-2 shrink-0">
                                  <div className="flex items-center gap-2">
                                    <div className="w-2 h-2 rounded-full bg-purple-500 animate-pulse"></div>
                                    <h3 className="font-black text-[11px] text-slate-700 uppercase tracking-wider">
                                      ജോയിന്റ് സെക്രട്ടറിമാർ
                                      <span className="block text-[8px] text-slate-400 font-mono tracking-widest uppercase mt-0.5 font-bold">Joint Secretaries (Max 2)</span>
                                    </h3>
                                  </div>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                  {jointSecretaries.map((m) => renderMemberCard(m))}
                                </div>
                              </div>
                            )}

                            {/* OTHER SECOND LEVEL OFFICE BEARERS (IF ANY) */}
                            {otherSecond.length > 0 && (
                              <div className="space-y-4 bg-slate-50/50 p-5 rounded-[22px] border border-slate-200/40 lg:col-span-2">
                                <div className="flex items-center gap-2 border-b border-indigo-100 pb-3 mb-2 shrink-0">
                                  <div className="w-2 h-2 rounded-full bg-slate-400"></div>
                                  <h3 className="font-black text-[11px] text-slate-700 uppercase tracking-wider">
                                    മറ്റ് ഭാരവാഹികൾ
                                    <span className="block text-[8px] text-slate-400 font-mono tracking-widest uppercase mt-0.5 font-bold">Other Office Bearers</span>
                                  </h3>
                                </div>
                                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
                                  {otherSecond.map((m) => renderMemberCard(m))}
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        {/* 3. EXECUTIVE MEMBERS COMPACT ADJACENT CLUSTER */}
                        {categorized.executive.length > 0 && (
                          <div className="space-y-4 bg-slate-50/50 p-6 rounded-[22px] border border-slate-200/40 w-full">
                            <div className="flex items-center gap-2 border-b border-amber-100 pb-3 mb-4 shrink-0">
                              <div className="w-2 h-2 rounded-full bg-[#c9a227] animate-pulse"></div>
                              <h3 className="font-black text-[11px] text-slate-800 uppercase tracking-wider">
                                എക്സിക്യൂട്ടീവ് അംഗങ്ങൾ
                                <span className="block text-[8px] text-slate-400 font-mono tracking-widest uppercase mt-0.5 font-bold">Executive Members</span>
                              </h3>
                            </div>
                            
                            <div className="flex flex-wrap gap-3 justify-start">
                              {categorized.executive.map((m) => {
                                const hasImage = m.imageUrl && m.imageUrl.trim() !== '';
                                return (
                                  <motion.div
                                    key={m.id}
                                    initial={{ opacity: 0, scale: 0.95 }}
                                    animate={{ opacity: 1, scale: 1 }}
                                    transition={{ duration: 0.2 }}
                                    className="flex items-center gap-2.5 px-3 py-1.5 bg-white border border-slate-200 rounded-full shadow-xs hover:shadow-sm hover:border-[#1a2b5c]/20 transition-all shrink-0"
                                  >
                                    {hasImage ? (
                                      <div className="w-6 h-6 rounded-full overflow-hidden border border-[#1a2b5c]/10 bg-slate-50 shrink-0">
                                        <img
                                          src={m.imageUrl}
                                          alt={m.name}
                                          className="w-full h-full object-cover"
                                          referrerPolicy="no-referrer"
                                          onError={(e) => {
                                            (e.target as HTMLImageElement).src = 'https://i.ibb.co/My4KQNbH/1000072034-removebg-preview-1.png';
                                          }}
                                        />
                                      </div>
                                    ) : (
                                      <div className="w-6 h-6 rounded-full bg-gradient-to-br from-indigo-50 to-brand-blue/10 border border-indigo-100 flex items-center justify-center text-[9px] font-black text-brand-blue uppercase shrink-0">
                                        {m.name.charAt(0)}
                                      </div>
                                    )}
                                    <div className="text-left leading-none">
                                      <h4 className="font-bold text-slate-800 text-[10px] md:text-xs">
                                        {m.name}
                                      </h4>
                                      {m.nameMl && (
                                        <p className="text-[9px] font-bold text-slate-400 mt-0.5 malayalam-text leading-none">
                                          {m.nameMl}
                                        </p>
                                      )}
                                    </div>
                                  </motion.div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>
            </section>

            {/* HCRS MEMBERSHIP BENEFITS SECTION */}
            <section className="space-y-8 max-w-6xl mx-auto pt-12 sm:pt-16 md:pt-20">
              <div className="text-center space-y-3 sm:space-y-4">
                <div className="inline-flex items-center gap-2 bg-[#1a2b5c]/10 text-[#1a2b5c] px-4 py-2 rounded-full border border-[#1a2b5c]/20 shadow-xs max-w-full flex-wrap justify-center">
                  <Award className="w-4 h-4 text-[#c9a227] shrink-0 stroke-[2.5]" />
                  <span className="font-black text-xs uppercase tracking-wider leading-snug break-words text-center">Member Privileges • അംഗത്വ ആനുകൂല്യങ്ങൾ</span>
                </div>
                <h2 className="text-2xl sm:text-3xl font-black text-[#1a2b5c] uppercase tracking-tight px-2 leading-tight">
                  HCRS Membership <span className="text-[#c9a227]">Benefits</span>
                </h2>
                <p className="text-slate-700 font-normal text-xs md:text-sm max-w-xl mx-auto px-4 sm:px-6">
                  By joining our registered collective, you unlock vital community support systems, legal standing, and advocacy channels.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
                {/* Benefit 1 */}
                <motion.div 
                  whileHover={{ y: -4 }}
                  className="bg-white border border-slate-200 p-8 rounded-[10px] shadow-sm flex flex-col justify-between relative overflow-hidden group transition-all text-left font-sans"
                >
                  <div className="absolute top-0 right-0 w-20 h-20 bg-[#1a2b5c]/3 rounded-full pointer-events-none max-md:hidden" />
                  <div className="space-y-4">
                    <div className="w-12 h-12 rounded-[6px] bg-[#1a2b5c]/5 border border-[#1a2b5c]/10 text-[#1a2b5c] flex items-center justify-center shadow-sm transition-transform">
                      <Briefcase className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-lg font-semibold text-slate-900 uppercase tracking-tight leading-tight">
                        Reclaiming Livelihoods
                      </h3>
                      <p className="text-[10px] text-[#1a2b5c] font-bold uppercase tracking-wider mt-1">
                        ജീവനമാർഗ്ഗ പുനരുദ്ധാരണം
                      </p>
                    </div>
                    <p className="text-slate-700 font-normal text-xs sm:text-sm leading-relaxed">
                      Working collectively to support members through awareness, welfare initiatives, and community revival efforts.
                    </p>
                  </div>
                  <div className="pt-4 border-t border-slate-100 mt-6 flex items-center justify-between text-[#1a2b5c]">
                    <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider">Life Recovery Block</span>
                    <span className="w-2 h-2 rounded-full bg-[#1a2b5c]" />
                  </div>
                </motion.div>

                {/* Benefit 2 */}
                <motion.div 
                  whileHover={{ y: -4 }}
                  className="bg-white border border-slate-200 p-8 rounded-[10px] shadow-sm flex flex-col justify-between relative overflow-hidden group transition-all text-left font-sans"
                >
                  <div className="absolute top-0 right-0 w-20 h-20 bg-[#c9a227]/3 rounded-full pointer-events-none max-md:hidden" />
                  <div className="space-y-4">
                    <div className="w-12 h-12 rounded-[6px] bg-[#c9a227]/5 border border-[#c9a227]/10 text-[#c9a227] flex items-center justify-center shadow-sm transition-transform">
                      <Scale className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-lg font-semibold text-slate-900 uppercase tracking-tight leading-tight">
                        Stand For Justice
                      </h3>
                      <p className="text-[10px] sm:text-[11px] text-[#c9a227] font-bold uppercase tracking-wider mt-1">
                        നീതിക്കായുള്ള നിലകൊള്ളൽ
                      </p>
                    </div>
                    <p className="text-slate-700 font-normal text-xs sm:text-sm leading-relaxed">
                      Members can participate in lawful representation efforts, petitions, and community advocacy initiatives.
                    </p>
                  </div>
                  <div className="pt-4 border-t border-slate-100 mt-6 flex items-center justify-between text-[#c9a227]">
                    <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider">Advocacy Standing</span>
                    <span className="w-2 h-2 rounded-full bg-[#c9a227]" />
                  </div>
                </motion.div>

                {/* Benefit 3 */}
                <motion.div 
                  whileHover={{ y: -4 }}
                  className="bg-white border border-slate-200 p-8 rounded-[10px] shadow-sm flex flex-col justify-between relative overflow-hidden group transition-all text-left font-sans"
                >
                  <div className="absolute top-0 right-0 w-20 h-20 bg-emerald-50 rounded-full pointer-events-none max-md:hidden" />
                  <div className="space-y-4">
                    <div className="w-12 h-12 rounded-[6px] bg-emerald-50 border border-emerald-100 text-emerald-600 flex items-center justify-center shadow-sm transition-transform">
                      <Shield className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-lg font-semibold text-slate-900 uppercase tracking-tight leading-tight">
                        Guaranteed Privacy
                      </h3>
                      <p className="text-[10px] sm:text-[11px] text-emerald-600 font-bold uppercase tracking-wider mt-1">
                        വ്യക്തിവിവര സുരക്ഷിതത്വം
                      </p>
                    </div>
                    <p className="text-slate-700 font-normal text-xs sm:text-sm leading-relaxed">
                      HCRS is committed to protecting member information through secure and responsible data handling practices.
                    </p>
                  </div>
                  <div className="pt-4 border-t border-slate-100 mt-6 flex items-center justify-between text-emerald-600">
                    <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider">Encrypted Safeguards</span>
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  </div>
                </motion.div>
              </div>
            </section>



            {/* Gallery Archive Grid Redesign */}
            <section className="space-y-8 max-w-6xl mx-auto pt-12 sm:pt-16 md:pt-20" id="gallery-preview">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 text-left">
                <div className="space-y-2">
                  <div className="inline-flex items-center gap-2 bg-amber-500/10 text-amber-900 px-4 py-2 rounded-full border border-amber-400/30 shadow-xs max-w-full flex-wrap">
                    <LayoutGrid className="w-4 h-4 text-amber-600 shrink-0 stroke-[2.5]" />
                    <span className="font-black text-xs uppercase tracking-wider leading-snug break-words">Visual Records</span>
                  </div>
                  <h2 className="text-2xl sm:text-3xl font-black text-[#1a2b5c] uppercase tracking-tight mt-1 leading-tight">
                    Secretariat <span className="text-[#c9a227]">Moments</span>
                  </h2>
                </div>
                
                <Button 
                  onClick={onGalleryClick}
                  className="bg-white hover:bg-slate-50 text-slate-800 rounded-[10px] px-5 h-12 font-semibold uppercase text-xs tracking-wider border border-slate-200 transition-all shadow-sm"
                >
                  Browse Full Gallery
                  <ChevronRight className="w-4 h-4 ml-1 text-[#1a2b5c]" />
                </Button>
              </div>

              {gallery.length > 0 ? (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
                  {gallery.slice(0, 4).map((item, index) => (
                    <motion.div
                      key={item.url + index}
                      whileHover={{ y: -4 }}
                      className="group relative aspect-[3/4] rounded-[10px] overflow-hidden bg-white p-1.5 border border-slate-200 shadow-sm cursor-pointer"
                      onClick={onGalleryClick}
                    >
                      <div className="w-full h-full rounded-[6px] overflow-hidden relative bg-slate-100">
                        <img 
                          src={normalizeImageUrl(item.url)} 
                          alt={item.title} 
                          className="w-full h-full object-cover transition-transform duration-700 group-hover:scale-105"
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            const target = e.currentTarget;
                            if (!target.dataset.retried) {
                              target.dataset.retried = 'true';
                              target.src = getProxiedImageUrl(item.url);
                            }
                          }}
                        />
                        <div className="absolute inset-0 bg-slate-900/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center backdrop-blur-[1px]">
                          <div className="bg-white text-slate-900 px-4 py-2 rounded-[6px] shadow text-[10px] font-bold uppercase tracking-wider whitespace-nowrap">
                            View Gallery
                          </div>
                        </div>
                      </div>
                    </motion.div>
                  ))}
                </div>
              ) : (
                <div className="bg-white rounded-[10px] p-12 border border-slate-200 shadow-sm flex flex-col items-center text-center space-y-4">
                   <div className="w-12 h-12 bg-slate-50 rounded-[6px] flex items-center justify-center text-slate-600 shadow-sm border border-slate-200">
                      <ImageIcon className="w-6 h-6" />
                   </div>
                   <div>
                     <h3 className="text-base font-semibold text-slate-900 uppercase tracking-tight font-sans">No Archive Photos Yet</h3>
                     <p className="text-slate-700 font-normal text-xs sm:text-sm max-w-sm mx-auto mt-1 leading-relaxed">Explore Secretariat updates once the administrators upload new event files.</p>
                   </div>
                </div>
              )}
            </section>

            {/* Map & Address Section */}
            {/* Restricted eLedger access is intentionally placed at the bottom of the public home page. */}
            <div className="max-w-4xl mx-auto w-full px-2 mt-12 sm:mt-16">
              <motion.div
                whileHover={{ scale: 1.015, y: -2 }}
                whileTap={{ scale: 0.985 }}
                className="relative group cursor-pointer"
                onClick={onELedgerClick}
              >
                <div className="absolute -inset-1 bg-gradient-to-r from-emerald-500/25 via-teal-500/20 to-emerald-600/25 rounded-3xl blur-xl opacity-70 group-hover:opacity-100 transition duration-500" />
                <div className="relative overflow-hidden rounded-3xl bg-white/70 dark:bg-slate-900/60 backdrop-blur-2xl border border-white/60 dark:border-white/10 shadow-[0_8px_32px_0_rgba(16,185,129,0.12)] p-4 sm:p-6 flex flex-col sm:flex-row items-center justify-between gap-4 sm:gap-6 transition-all duration-300 group-hover:border-emerald-500/40 group-hover:shadow-[0_12px_40px_0_rgba(16,185,129,0.2)]">
                  <div className="absolute inset-x-0 top-0 h-1/2 bg-gradient-to-b from-white/40 to-transparent pointer-events-none rounded-t-3xl" />
                  <div className="flex items-center gap-4 sm:gap-5 w-full sm:w-auto">
                    <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-700 p-0.5 shadow-lg shadow-emerald-600/25 flex items-center justify-center shrink-0 text-white">
                      <div className="w-full h-full rounded-[14px] bg-gradient-to-br from-emerald-600 to-teal-800 flex items-center justify-center">
                        <Lock className="w-6 h-6 stroke-[2.2] text-white" />
                      </div>
                    </div>
                    <div className="space-y-1 text-left min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border border-emerald-500/20">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                          Authorized Portal
                        </span>
                        <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400">23 Seats</span>
                      </div>
                      <h3 className="text-lg sm:text-xl font-black text-slate-900 dark:text-white tracking-tight uppercase font-heading">Go to eledger portal</h3>
                      <p className="text-xs text-slate-600 dark:text-slate-400 font-medium line-clamp-1">
                        {lang === 'ml'
                          ? 'സ്റ്റേറ്റ് കമ്മിറ്റി അംഗങ്ങൾ, ട്രഷറർ, ഓഡിറ്റർ എന്നിവർക്കുള്ള നിയന്ത്രിത പോർട്ടൽ'
                          : 'Restricted portal for State Committee (Admin, Treasurer, Auditor & 20 Members)'}
                      </p>
                    </div>
                  </div>
                  <div className="w-full sm:w-auto shrink-0">
                    <div className="w-full sm:w-auto px-6 py-3.5 rounded-2xl bg-gradient-to-r from-emerald-600 via-teal-600 to-emerald-700 hover:from-emerald-500 hover:to-teal-600 text-white font-black text-xs uppercase tracking-widest flex items-center justify-center gap-2.5 shadow-lg shadow-emerald-900/20 transition-all group-hover:scale-[1.02] active:scale-95">
                      <Lock className="w-3.5 h-3.5 stroke-[2.5]" />
                      <span>State Committee Login</span>
                      <ChevronRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
                    </div>
                  </div>
                </div>
              </motion.div>
            </div>

            <section id="contact-us" className="bg-white border border-slate-200 rounded-[10px] shadow-sm overflow-hidden grid grid-cols-1 md:grid-cols-2 max-w-6xl mx-auto mt-12 sm:mt-16 md:mt-20 text-left font-sans">
              <div className="p-8 md:p-12 space-y-10">
                <div className="space-y-3">
                  <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 uppercase tracking-tight leading-tight">Connect with HCRS</h2>
                  <p className="text-slate-700 font-normal text-xs sm:text-sm leading-relaxed max-w-md px-1 sm:px-0">For queries regarding registrations, identity verification or the financial context registry.</p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-8">
                  <div className="flex gap-4 items-start">
                    <div className="w-10 h-10 bg-[#1a2b5c]/5 rounded-[6px] flex items-center justify-center text-[#1a2b5c] shrink-0 border border-[#1a2b5c]/10">
                      <MapPin className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-[10px] sm:text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-1">Headquarters</p>
                      <p className="text-slate-800 text-xs sm:text-sm font-normal leading-relaxed">{settings.address}</p>
                    </div>
                  </div>

                  <div className="flex gap-4 items-start">
                    <div className="w-10 h-10 bg-[#c9a227]/5 rounded-[6px] flex items-center justify-center text-[#c9a227] shrink-0 border border-[#c9a227]/10">
                      <Phone className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-[10px] sm:text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-1">Helpline</p>
                      <p className="text-slate-800 text-xs sm:text-sm font-normal">{settings.phone}</p>
                    </div>
                  </div>

                  <div className="flex gap-4 items-start">
                    <div className="w-10 h-10 bg-[#1a2b5c]/5 rounded-[6px] flex items-center justify-center text-[#1a2b5c] shrink-0 border border-[#1a2b5c]/10">
                      <Mail className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-[10px] sm:text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-1">Email Office</p>
                      <p className="text-slate-800 text-xs sm:text-sm font-normal break-all leading-normal">{settings.email}</p>
                    </div>
                  </div>

                  <div className="flex gap-4 items-start">
                    <div className="w-10 h-10 bg-[#c9a227]/5 rounded-[6px] flex items-center justify-center text-[#c9a227] shrink-0 border border-[#c9a227]/10">
                      <Globe className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-[10px] sm:text-[11px] font-bold text-slate-600 uppercase tracking-wider mb-1">Official Site</p>
                      <a href={settings.website} target="_blank" rel="noreferrer" className="text-slate-800 text-xs sm:text-sm font-normal hover:text-[#c9a227] transition-colors break-all leading-normal">{settings.website}</a>
                    </div>
                  </div>
                </div>
              </div>
              
              <div className="bg-slate-50 relative flex items-center justify-center p-8 overflow-hidden border-t md:border-t-0 md:border-l border-slate-200 fn-sans">
                <div className="relative bg-white p-8 rounded-[10px] shadow-sm border border-slate-200 text-center space-y-4 max-w-xs w-full">
                  <div className="w-12 h-12 bg-[#1a2b5c] text-white rounded-[6px] mx-auto flex items-center justify-center shadow">
                    <MapPin className="w-6 h-6 text-[#c9a227]" />
                  </div>
                  <div>
                    <h3 className="text-base font-semibold text-slate-900 uppercase tracking-tight">Active Districts</h3>
                    <p className="text-slate-700 font-normal text-xs sm:text-sm mt-2 leading-relaxed">{settings.districtDetails}</p>
                  </div>
                </div>
              </div>
            </section>

            {/* Simple Clean Modern Footer */}
            <footer className="pt-12 border-t border-white/15 max-w-5xl mx-auto pb-6">
               <div className="flex flex-col sm:flex-row justify-between items-center gap-4 text-center sm:text-left text-xs text-slate-300">
                  <div className="flex items-center gap-2">
                    <Logo size="sm" className="h-[24px] w-auto border border-slate-200/30 p-0.5 rounded bg-white" />
                    <p className="font-bold">© {new Date().getFullYear()} HCRS Society. Public Registry Channel.</p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-4 font-bold uppercase tracking-wider text-[9px]">
                    <a href="#privacy" className="hover:text-[#c9a227] transition-colors">Privacy Policy</a>
                    <a href="#terms" className="hover:text-[#c9a227] transition-colors">Terms & Conditions</a>
                    <a href="#refund" className="hover:text-[#c9a227] transition-colors">Refund Policy</a>
                    <a href="#contact" className="hover:text-[#c9a227] transition-colors">Contact Us</a>
                    <button 
                      onClick={onELedgerClick}
                      className="text-emerald-400 hover:text-emerald-300 font-extrabold flex items-center gap-1 bg-emerald-950/40 hover:bg-emerald-900/60 px-2 py-0.5 rounded border border-emerald-500/30 transition-all cursor-pointer"
                    >
                      <span>eLedger Public Portal</span>
                    </button>
                    <button 
                      onClick={onGoogleLogin || onLoginClick}
                      className="text-amber-400 hover:text-amber-300 font-extrabold flex items-center gap-1 bg-white/10 hover:bg-white/20 px-2 py-0.5 rounded border border-white/20 transition-all cursor-pointer"
                    >
                      <ShieldCheck className="w-3 h-3 text-amber-400" />
                      <span>Admin Portal (Google Login)</span>
                    </button>
                  </div>
               </div>
            </footer>
          </motion.div>
        ) : stage === 'guidelines' ? (
          <motion.div
            ref={guidelinesStartRef}
            key="guidelines"
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            className="max-w-2xl mx-auto px-4 pb-24 pt-4 scroll-mt-16 sm:scroll-mt-20"
          >
            <Card className="border border-slate-200 bg-white shadow-sm overflow-hidden rounded-[10px]">
              <CardHeader className="bg-slate-50 border-b border-slate-200 pb-6 pt-6 px-8 md:px-10">
                <div className="flex justify-between items-center">
                  <CardTitle className="text-xl font-semibold flex items-center gap-3 text-slate-900 uppercase tracking-tight font-sans">
                    <ShieldCheck className="w-5 h-5 text-[#c9a227]" />
                    {t('guidelines_title', 'Registry Guidelines')}
                  </CardTitle>
                  <Button 
                    variant="ghost" 
                    onClick={() => setStage('landing')} 
                    className="rounded-[6px] w-9 h-9 p-0 hover:bg-slate-100 border border-slate-200 text-slate-600 transition-all"
                  >
                     <ArrowLeft className="w-4 h-4" />
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-6 pt-8 pb-4 px-8 md:px-10">
                <div className="space-y-4 max-h-[380px] overflow-y-auto pr-2 custom-scrollbar text-left font-sans">
                  {[
                    t('rule_1', 'Membership is strictly open only to citizens supportive of the HCRS core objectives.'),
                    t('rule_2', 'Digital identity credentials are dynamically generated after verified payment & approval.'),
                    t('rule_3', 'Intentional submission of falsified credentials constitutes permanent blacklisting.'),
                    t('rule_4', 'The Digital identity card is a secure dynamic property issued in Kerala division.'),
                    t('rule_5', 'All registration and member registry verification fees are completely non-refundable.')
                  ].map((text, idx) => (
                    <div key={idx} className="flex gap-4 items-start group">
                      <div className="w-6 h-6 rounded-[4px] bg-[#1a2b5c] text-white flex items-center justify-center shrink-0">
                        <span className="font-semibold text-xs">{idx + 1}</span>
                      </div>
                      <p className="text-xs font-normal text-slate-600 leading-relaxed pt-0.5">{text}</p>
                    </div>
                  ))}
                </div>

                <div 
                  className="flex items-center space-x-4 p-4 bg-slate-50 hover:bg-slate-100/50 rounded-[10px] border border-slate-200 transition-all cursor-pointer w-full group" 
                  onClick={() => setAgreed(!agreed)}
                >
                  <Checkbox 
                    id="terms" 
                    checked={agreed} 
                    onCheckedChange={(checked) => setAgreed(checked as boolean)}
                    className="data-[state=checked]:bg-[#1a2b5c] data-[state=checked]:border-[#1a2b5c] border border-slate-300 w-5 h-5 rounded-[4px] transition-transform"
                  />
                  <Label 
                    htmlFor="terms" 
                    className="text-xs font-normal cursor-pointer select-none text-slate-600 leading-normal"
                  >
                    {t('guidelines_agree_checkbox', 'I agree to the terms and hereby proceed to the public registry.')}
                  </Label>
                </div>
              </CardContent>
              <CardFooter className="pt-2 pb-8 px-8 md:px-10">
                <Button 
                  className="w-full h-12 font-semibold rounded-[10px] transition-all shadow-sm disabled:opacity-40 uppercase tracking-wider text-xs bg-[#1a2b5c] text-[#FFFFFF] hover:bg-[#233875] disabled:hover:opacity-40"
                  disabled={!agreed}
                  onClick={onAccept}
                >
                  {t('guidelines_btn_proceed', 'Proceed to registry form')}
                </Button>
              </CardFooter>
            </Card>
          </motion.div>
        ) : stage === 'claim_check' ? (
          <motion.div
            key="claim_check"
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            className="max-w-2xl mx-auto px-4 pb-24 pt-4"
          >
            <Card className="border border-slate-200 bg-white shadow-sm overflow-hidden rounded-[10px]">
              <CardHeader className="bg-slate-50 border-b border-slate-200 pb-6 pt-6 px-8 md:px-10">
                <div className="flex justify-between items-center">
                  <CardTitle className="text-xl font-semibold flex items-center gap-3 text-slate-950 uppercase tracking-tight font-sans">
                    <Info className="w-5 h-5 text-[#1a2b5c]" />
                    മെമ്പർ വിവര രജിസ്ട്രി
                  </CardTitle>
                  <Button 
                    variant="ghost" 
                    onClick={() => {
                      setStage('landing');
                      setClaimResult(null);
                    }} 
                    className="rounded-[6px] w-9 h-9 p-0 hover:bg-slate-100 border border-slate-200 text-slate-600 transition-all"
                  >
                     <ArrowLeft className="w-4 h-4" />
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-8 pt-8 pb-6 px-8 md:px-10">
                {!claimResult ? (
                  <div className="space-y-8">
                    {settings.verificationVideoUrl && (
                      <YouTubeVideoCard
                        url={settings.verificationVideoUrl}
                        title={settings.verificationVideoTitle || 'സ്റ്റേറ്റ്മെന്റ് & വെരിഫിക്കേഷൻ ഫോം എങ്ങനെ പൂരിപ്പിക്കാം?'}
                        description="സ്റ്റേറ്റ്മെന്റ് & വെരിഫിക്കേഷൻ ഫോം സംബന്ധിച്ച വിശദീകരണം കാണുക"
                        buttonLabel="ഇതിനെക്കുറിച്ച് അറിയാൻ വീഡിയോ കാണുക"
                        compact
                      />
                    )}
                    {/* Secure and Trusted Registry Information Block */}
                    <div className="bg-slate-50 border border-slate-200 p-6 rounded-[10px] space-y-4 text-left font-sans">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-[6px] bg-[#1a2b5c]/5 border border-[#1a2b5c]/10 flex items-center justify-center text-[#1a2b5c] shrink-0">
                          <Info className="w-5 h-5" />
                        </div>
                        <div>
                          <h3 className="text-base font-semibold text-slate-900 leading-tight uppercase">Member Statement & Verification Form</h3>
                          <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 mt-1">
                            <span className="inline-flex bg-[#1a2b5c]/5 text-[#1a2b5c] border border-[#1a2b5c]/10 font-bold text-[8px] tracking-wider uppercase px-2 py-0.5 rounded-[4px] shrink-0">
                              Verified Information Collection
                            </span>
                            <span className="text-[9px] font-bold text-slate-500 uppercase tracking-wider">Verified Member Information Portal</span>
                          </div>
                        </div>
                      </div>
                      
                      <div className="text-xs text-slate-600 font-normal space-y-3 leading-relaxed border-t border-slate-200 pt-4">
                        <p className="font-semibold text-slate-800">
                          This portal is designed to collect and verify financial information from members for planning, coordination, and support purposes.
                        </p>
                        
                        <div className="space-y-1.5 pl-3 border-l-2 border-[#1a2b5c]/30 pb-0.5 mt-2">
                          <p className="text-[10px] font-bold text-[#1a2b5c] uppercase tracking-wider mb-1">The information collected will help identify:</p>
                          <p className="flex items-start gap-1.5 text-[11px] text-slate-700">
                            <span className="text-[#c9a227] shrink-0">•</span> Members facing urgent financial difficulties
                          </p>
                          <p className="flex items-start gap-1.5 text-[11px] text-slate-700">
                            <span className="text-[#c9a227] shrink-0">•</span> Members requiring priority consideration for future support initiatives
                          </p>
                          <p className="flex items-start gap-1.5 text-[11px] text-slate-700">
                            <span className="text-[#c9a227] shrink-0">•</span> Members who wish to continue participating in future business opportunities
                          </p>
                          <p className="flex items-start gap-1.5 text-[11px] text-slate-700">
                            <span className="text-[#c9a227] shrink-0">•</span> Members who prefer settlement and closure of their financial involvement upon resolution
                          </p>
                        </div>
                        
                        <p className="text-slate-600 text-[11px]">
                          The information submitted through this registry will be compiled, verified, and may be shared with the Highrich Management and Legal Team for reference, planning, verification, and member support activities.
                        </p>
                        
                        <p className="text-slate-600 text-[11px]">
                          This registry is intended solely for information collection, member verification, and support planning purposes.
                        </p>
                        
                        <p className="bg-[#1a2b5c]/5 border border-[#1a2b5c]/15 p-3.5 rounded-[6px] text-[10px] text-slate-700 font-semibold leading-normal">
                          <strong>Note:</strong> Submission of information does not constitute a legal claim, compensation claim, or guarantee of payment.
                        </p>
                      </div>

                      <div className="bg-[#c9a227]/10 border border-amber-200 p-4 rounded-[6px] mt-4">
                        <p className="text-xs font-semibold text-slate-800 leading-relaxed">
                          വിവര രജിസ്ട്രി ഫോം ആക്സസ് ചെയ്യുന്നതിനായി ദയവായി നിങ്ങളുടെ രജിസ്റ്റർ ചെയ്ത മൊബൈൽ നമ്പർ നൽകി വേരിഫൈ ചെയ്യുക:
                          <span className="text-[10px] text-[#c9a227] block mt-1.5 uppercase font-bold tracking-wider">Please enter your registered mobile number to check eligibility and proceed to the registry.</span>
                        </p>
                      </div>
                    </div>

                    <div className="space-y-3 font-sans text-left">
                      <Label className="text-[11px] font-bold uppercase text-slate-600 tracking-wider">Mobile Number (മൊബൈൽ നമ്പർ)</Label>
                      <div className="relative">
                        <Phone className="absolute left-4 top-3.5 w-4 h-4 text-slate-400" />
                        <Input 
                          type="tel"
                          maxLength={16}
                          value={claimMobile}
                          onChange={(e) => { const d = e.target.value.replace(/\D/g, ''); setClaimMobile(d.length > 10 ? d.slice(-10) : d); }}
                          placeholder="**********"
                          className="pl-11 h-12 bg-white border border-slate-200 focus:border-[#c9a227] focus:ring-0 transition-all rounded-[6px] font-semibold font-mono text-lg text-slate-900"
                        />
                      </div>
                    </div>

                    <Button 
                      onClick={async () => {
                        if (!claimMobile || !/^\d{10}$/.test(claimMobile)) {
                          toast.error('സാധുവായ 10 അക്ക മൊബൈൽ നമ്പർ നൽകുക / Please enter a valid 10-digit mobile number');
                          return;
                        }
                        setCheckingClaim(true);
                        setClaimResult(null);
                        try {
                          // Check if they already submitted a claim
                          let claimsSnap;
                          let submitted = false;
                          try {
                            const m10 = claimMobile.trim();
                            const claimsQ = query(collection(db, 'claims'), where('userMobile', 'in', [m10, `+91${m10}`, `91${m10}`, `0${m10}`, `+91 ${m10}`]), limit(1));
                            claimsSnap = await getDocs(claimsQ);
                            if (claimsSnap && !claimsSnap.empty) {
                              submitted = true;
                            }
                          } catch (err: any) {
                            console.error("Claims query error:", err);
                          }
                          setUserHasSubmittedClaim(submitted);

                          // Same tolerant lookup as Member Sign In: older/imported records may store the
                          // mobile as +91…, 91…, 0…, "+91 …", a number, or only in the placeholder email.
                          const m10 = claimMobile.trim();
                          const usersCol = collection(db, 'users');
                          let foundDocs: any[] = [];
                          const tryQ = async (q: any) => {
                            if (foundDocs.length) return;
                            try { const s = await getDocs(q); if (!s.empty) foundDocs = s.docs; } catch (_) {}
                          };
                          await tryQ(query(usersCol, where('mobile', 'in', [m10, `+91${m10}`, `91${m10}`, `0${m10}`, `+91 ${m10}`]), limit(5)));
                          await tryQ(query(usersCol, where('mobile', '==', Number(m10)), limit(5)));
                          await tryQ(query(usersCol, where('email', '==', `${m10}@hcrs.society`), limit(5)));
                          for (const f of ['cleanMobile', 'phone', 'whatsapp']) await tryQ(query(usersCol, where(f, '==', m10), limit(5)));
                          const querySnapshot = { empty: foundDocs.length === 0, docs: foundDocs };
                          if (!querySnapshot.empty) {
                            const foundUser = querySnapshot.docs[0].data();
                            const isPending = foundUser.status === 'pending';
                            const isRenewalPending = !!foundUser.renewalPending;
                            
                            // Check if they are expired
                            const isLife = String(foundUser.membership_type || '').toUpperCase().includes('LIFE') ||
                              String(foundUser.membershipType || '').toUpperCase().includes('LIFE');
                            const isUserExpired = !isLife && (isRenewalPending || (() => {
                              const exp = foundUser.expiryDate;
                              if (!exp) {
                                const reg = foundUser.registrationDate;
                                if (!reg) return false;
                                const regD = reg.toDate ? reg.toDate() : (reg.seconds ? new Date(reg.seconds * 1000) : new Date(reg));
                                if (isNaN(regD.getTime())) return false;
                                const expD = new Date(regD);
                                expD.setFullYear(expD.getFullYear() + 1);
                                return expD.getTime() < Date.now();
                              }
                              const d = exp.toDate ? exp.toDate() : (exp.seconds ? new Date(exp.seconds * 1000) : new Date(exp));
                              return isNaN(d.getTime()) ? false : d.getTime() < Date.now();
                            })());

                            if (isPending) {
                              setClaimUserStatus('pending');
                              toast.info('അംഗത്വം അപ്പ്രൂവൽ പ്രക്രിയയിലാണ്! (Membership approval is pending.)');
                            } else if (isRenewalPending) {
                              setClaimUserStatus('renewal_pending');
                              toast.info('അംഗത്വം റിന്യൂവൽ അപ്പ്രൂവൽ പ്രക്രിയയിലാണ്! (Renewal approval is pending.)');
                            } else if (isUserExpired) {
                              setClaimUserStatus('expired');
                              toast.warning('മെമ്പർഷിപ്പ് കാലാവധി കഴിഞ്ഞിരിക്കുന്നു! (Membership validity has expired!)');
                            } else {
                              setClaimUserStatus('active');
                              toast.success('മൊബൈൽ നമ്പർ കണ്ടെത്തി! നിങ്ങളുടെ Password (PIN) അടിക്കുക.');
                            }

                            setClaimResult('registered');
                          } else {
                            toast.info('ഈ നമ്പർ കണ്ടെത്താനായില്ല. Member Sign In വഴി ശ്രമിക്കുക. (Number not found.)');
                            setClaimResult('not_found');
                          }
                        } catch (e: any) {
                          console.error("Verification error:", e);
                          const errMsg = e?.message || String(e);
                          toast.error(`വേриഫിക്കേഷൻ പരാജയപ്പെട്ടു: ${errMsg}. ദയവായി വീണ്ടും ശ്രമിക്കുക.`);
                        } finally {
                          setCheckingClaim(false);
                        }
                      }}
                      disabled={checkingClaim}
                      className="w-full h-12 font-semibold rounded-[10px] transition-all bg-[#1a2b5c] text-white hover:bg-[#233875] uppercase tracking-wider text-xs shadow-sm"
                    >
                      {checkingClaim ? 'പരിശോധിക്കുന്നു (Checking...)' : 'മൊബൈൽ നമ്പർ വേരിഫൈ ചെയ്യുക (Verify Mobile)'}
                    </Button>
                  </div>
                ) : claimResult === 'registered' ? (
                  <div className="space-y-6 text-left py-2 font-sans">
                    <div className="text-center">
                      <div className="w-12 h-12 bg-[#c9a227]/5 border border-amber-200 rounded-[6px] flex items-center justify-center mx-auto text-[#c9a227] mb-3">
                        <ShieldCheck className="w-6 h-6" />
                      </div>
                      <h3 className="text-lg font-semibold text-slate-900 uppercase tracking-tight leading-none">
                        നിലവിലുള്ള ഒഫീഷ്യൽ മെമ്പർ!
                      </h3>
                      <p className="text-slate-500 font-normal text-[10px] uppercase tracking-wider mt-1.5">Please enter Secure PIN to access your ID Card and Information Registry.</p>
                    </div>

                    <div className="bg-slate-50 border border-slate-200 p-5 rounded-[6px] flex items-center justify-between shadow-sm">
                      <div>
                        <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider leading-none">Registered Number</p>
                        <p className="text-base font-semibold text-slate-800 tracking-tight font-mono mt-2">{claimMobile}</p>
                      </div>
                      <Button 
                        variant="outline" 
                        size="sm"
                        onClick={() => {
                          setClaimResult(null);
                          setClaimMobile('');
                          setClaimPin('');
                        }}
                        className="text-[10px] text-[#c9a227] font-bold uppercase tracking-wider border border-[#c9a227]/25 bg-[#c9a227]/3 hover:bg-[#c9a227]/10 rounded-[6px]"
                      >
                        Change Number
                      </Button>
                    </div>

                    {/* Accurate Status Display */}
                    {claimUserStatus === 'pending' && (
                      <div className="bg-amber-50 border-2 border-amber-300 rounded-xl p-4 space-y-1.5 text-left">
                        <div className="flex items-center gap-1.5 text-amber-950 font-black uppercase text-xs tracking-wider">
                          <span className="w-2.5 h-2.5 rounded-full bg-amber-500 animate-pulse shrink-0" />
                          അംഗത്വ അപ്പ്രൂവലിനായി കാത്തിരിക്കുന്നു (Pending Approval)
                        </div>
                        <p className="text-slate-800 font-medium text-xs leading-relaxed">
                          നിങ്ങളുടെ പുതിയ മെമ്പർഷിപ്പ് രജിസ്ട്രേഷൻ അഡ്മിൻ പാനലിൽ വെരിഫിക്കേഷനിലാണ്. അഡ്മിൻ അപ്പ്രൂവ് ചെയ്തതിന് ശേഷം മാത്രമേ ക്ലെയിം വിവരങ്ങൾ സമർപ്പിക്കാൻ സാധിക്കുകയുള്ളൂ.
                        </p>
                      </div>
                    )}

                    {claimUserStatus === 'renewal_pending' && (
                      <div className="bg-orange-50 border-2 border-orange-300 rounded-xl p-4 space-y-1.5 text-left">
                        <div className="flex items-center gap-1.5 text-orange-950 font-black uppercase text-xs tracking-wider">
                          <span className="w-2.5 h-2.5 rounded-full bg-orange-500 animate-pulse shrink-0" />
                          റിന്യൂവൽ അപ്പ്രൂവലിനായി കാത്തിരിക്കുന്നു (Renewal Pending)
                        </div>
                        <p className="text-slate-800 font-medium text-xs leading-relaxed">
                          നിങ്ങൾ സബ്മിറ്റ് ചെയ്ത ₹100 റിന്യൂവൽ പേയ്മെന്റ് വെരിഫൈ ചെയ്യാൻ ബാക്കിയാണ്. അഡ്മിൻ ഇത് അപ്പ്രൂവ് ചെയ്തയുടൻ ക്ലെയിം പോർട്ടലിൽ പ്രവേശിക്കാൻ സാധിക്കും.
                        </p>
                      </div>
                    )}

                    {claimUserStatus === 'expired' && (
                      <div className="bg-rose-50 border-2 border-rose-300 rounded-xl p-4 space-y-2 text-left">
                        <div className="flex items-center gap-1.5 text-rose-950 font-black uppercase text-xs tracking-wider">
                          <span className="w-2.5 h-2.5 rounded-full bg-rose-600 animate-pulse shrink-0" />
                          മെമ്പർഷിപ്പ് കാലാവധി കഴിഞ്ഞിരിക്കുന്നു (Membership Expired)
                        </div>
                        <p className="text-slate-800 font-medium text-xs leading-relaxed">
                          നിങ്ങളുടെ മെമ്പർഷിപ്പ് കാലാവധി അവസാനിച്ചിരിക്കുന്നു. ക്ലെയിം വിവരങ്ങൾ രേഖപ്പെടുത്താൻ ആദ്യം ലോഗിൻ ചെയ്ത് ₹100 അടച്ചു അംഗത്വം പുതുക്കേണ്ടതുണ്ട്.
                        </p>
                        <div className="pt-2">
                          <Button
                            type="button"
                            onClick={() => {
                              setStage('landing');
                              if (onRenewWithMobile) {
                                onRenewWithMobile(claimMobile);
                              } else {
                                onRenew();
                              }
                            }}
                            className="w-full h-11 rounded-xl bg-gradient-to-r from-red-600 to-rose-700 hover:from-red-700 hover:to-rose-800 text-white font-black text-xs uppercase shadow-md cursor-pointer"
                          >
                            അംഗത്വം പുതുക്കുക ₹100 (Renew Now)
                          </Button>
                        </div>
                      </div>
                    )}

                    {claimUserStatus === 'active' && (
                      <div className="space-y-3">
                        <div className="bg-green-50/40 border border-green-150 rounded-[6px] p-4 space-y-1 my-2 text-slate-800 font-normal text-xs leading-relaxed">
                          <div className="flex items-center gap-1.5 text-green-800 font-bold uppercase text-[10px] tracking-wider">
                            <span className="w-2 h-2 rounded-full bg-green-500 shrink-0" />
                            മെമ്പർഷിപ്പ് ആക്ടീവ് ആണ് (Active Official Member)
                          </div>
                          <p className="text-slate-500 text-[11px] font-normal leading-normal">
                            സ്റ്റേറ്റ്മെന്റ് വിവരങ്ങൾ രേഖപ്പെടുത്തുന്നതിനായി നിങ്ങളുടെ രഹസ്യ PIN നൽകാവുന്നതാണ്.
                          </p>
                        </div>

                        {userHasSubmittedClaim && (
                          <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-[6px] p-4 space-y-1.5 text-xs font-semibold">
                            <p className="font-bold text-[11px] text-amber-800 uppercase tracking-wider flex items-center gap-2">
                              <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0 block animate-pulse" />
                              പ്രധാന അറിയിപ്പ് (Important Notice)
                            </p>
                            <p className="leading-relaxed text-slate-700 font-normal text-xs">
                              താങ്കളുടെ ഫോൺ വഴിയുള്ള സപ്പോർട്ട് ക്ലൈം ഫോം വിജയകരമായി ഫിൽ ചെയ്തു കഴിഞ്ഞതാണ്. ഇനി നിങ്ങളുടെ കുടുംബത്തിലെ പരമാവധി മൂന്ന് (3) പേർക്ക് കൂടി മാത്രമേ വിവരങ്ങൾ രേഖപ്പെടുത്താൻ അവസരമുള്ളൂ.
                            </p>
                          </div>
                        )}
                      </div>
                    )}

                    {claimUserStatus === 'active' && (
                      <div className="space-y-3">
                        <Label className="text-[11px] font-bold uppercase text-slate-600 tracking-wider">Security PIN (പാസ്‌വേഡ് അടിക്കുക)</Label>
                        <Input 
                          type="password"
                          maxLength={12}
                          value={claimPin}
                          onChange={(e) => {
                            setClaimPin(e.target.value);
                            if (claimPinError) setClaimPinError(null);
                          }}
                          placeholder="••••"
                          className={`h-12 bg-white border ${claimPinError ? 'border-red-500 ring-2 ring-red-500/20 bg-red-50/20' : 'border-slate-200 focus:border-[#c9a227]'} focus:ring-0 transition-all rounded-[6px] font-semibold text-center text-lg tracking-widest font-mono text-slate-900`}
                        />
                        {claimPinError && (
                          <div className="p-3.5 bg-red-50 border-2 border-red-500 rounded-lg flex items-start gap-2.5 text-red-800 shadow-xs animate-in fade-in slide-in-from-top-1 duration-200">
                            <AlertCircle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                            <div className="text-xs font-bold leading-relaxed">
                              {claimPinError}
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="pt-4 flex flex-col gap-4">
                      {claimUserStatus === 'active' && (
                        <Button 
                          onClick={async () => {
                            if (!claimPin || claimPin.length < 4) {
                              setClaimPinError('സാധുവായ PIN നൽകുക / Please enter your secure PIN');
                              toast.error('സാധുവായ PIN നൽകുക / Please enter your secure PIN');
                              return;
                            }
                            setClaimPinError(null);
                            setLoggingInClaim(true);
                            try {
                              if (typeof window !== 'undefined') {
                                sessionStorage.setItem('hcrs_claim_redirect', 'true');
                              }
                              const res: any = await onLoginDirect?.(claimMobile, claimPin);
                              const isSuccess = res === true || (res && res.success === true);
                              if (!isSuccess) {
                                if (typeof window !== 'undefined') {
                                  sessionStorage.removeItem('hcrs_claim_redirect');
                                }
                                const errText = (res && res.error) || 'തെറ്റായ പാസ്‌വേഡ്! താങ്കളുടെ ശരിയായ 6 അക്ക പാസ്‌വേഡ് നൽകുക.';
                                setClaimPinError(errText);
                              }
                            } catch (err: any) {
                              if (typeof window !== 'undefined') {
                                sessionStorage.removeItem('hcrs_claim_redirect');
                              }
                              setClaimPinError(err?.message || 'ലോഗിൻ പരാജയപ്പെട്ടു.');
                              console.error(err);
                            } finally {
                              setLoggingInClaim(false);
                            }
                          }}
                          disabled={loggingInClaim}
                          className="w-full h-12 bg-[#1a2b5c] hover:bg-[#233875] text-white font-semibold uppercase text-xs tracking-wider rounded-[10px] shadow-sm flex items-center justify-center gap-2"
                        >
                          {loggingInClaim ? 'ലോഗിൻ ചെയ്യുന്നു (Logging inside...)' : 'ലോഗിൻ ചെയ്യുക (Secure Login)'}
                        </Button>
                      )}
                      
                      <Button 
                        variant="ghost" 
                        onClick={() => {
                          setClaimResult(null);
                          setClaimMobile('');
                          setClaimPin('');
                          setClaimPinError(null);
                        }}
                        className="w-full h-12 border border-slate-200 text-slate-600 hover:bg-slate-50 font-semibold uppercase text-[10px] rounded-[10px]"
                      >
                        Return Home
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-6 text-center py-4 font-sans">
                    <div className="w-12 h-12 bg-amber-100 rounded-[6px] flex items-center justify-center mx-auto border border-amber-200 text-[#c9a227] shadow-sm mb-3">
                      <UserPlus className="w-6 h-6 cursor-not-allowed" />
                    </div>
                    
                    <div className="space-y-1">
                      <h3 className="text-xl font-semibold text-slate-900 uppercase tracking-tight leading-none">
                        ഈ നമ്പർ കണ്ടെത്താനായില്ല
                      </h3>
                      <p className="text-[#c9a227] font-bold text-[10px] uppercase tracking-wider block pt-1">Mobile Number Not Found</p>
                    </div>

                    <p className="text-slate-600 font-normal text-xs leading-relaxed max-w-md mx-auto">
                      നിങ്ങൾ നിലവിൽ HCRS അംഗമാണെങ്കിൽ, പുതിയ മെമ്പർഷിപ്പ് എടുക്കരുത്. ആദ്യം താഴെയുള്ള <b>Member Sign In</b> വഴി മൊബൈൽ നമ്പറും പാസ്‌വേഡും നൽകി ലോഗിൻ ചെയ്യുക. എന്നിട്ടും കഴിയുന്നില്ലെങ്കിൽ ജില്ലാ ഹെൽപ്‌ഡെസ്കുമായി ബന്ധപ്പെടുക. ഇതുവരെ അംഗത്വം എടുക്കാത്തവർ മാത്രം പുതിയ മെമ്പർഷിപ്പ് (₹200) എടുക്കുക.
                      <br/>
                      <span className="text-[10px] text-slate-400 font-normal block mt-3 uppercase tracking-wider leading-relaxed">If you are already a member, do not register again. Please use Member Sign In first. Only new members should register (₹200).</span>
                    </p>

                    <div className="pt-6 flex flex-col sm:flex-row gap-4">
                      <Button 
                        variant="ghost" 
                        onClick={() => {
                          setClaimResult(null);
                          setClaimMobile('');
                        }}
                        className="flex-1 h-12 border border-slate-200 text-slate-600 hover:bg-slate-50 font-semibold uppercase text-[10px] rounded-[10px]"
                      >
                        Search Again
                      </Button>
                      <Button 
                        onClick={onLoginClick}
                        className="flex-1 h-12 bg-[#1a2b5c] hover:bg-[#233875] text-white font-semibold uppercase text-[10px] tracking-wider rounded-[10px] shadow-sm"
                      >
                        Member Sign In
                      </Button>
                      <Button 
                        variant="outline"
                        onClick={() => onRegisterWithMobile?.(claimMobile)}
                        className="flex-1 h-12 border border-[#c9a227] text-[#967414] hover:bg-amber-50 font-semibold uppercase text-[10px] tracking-wider rounded-[10px]"
                      >
                         പുതിയ അംഗത്വം ₹200 (New Member)
                      </Button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </motion.div>
        ) : stage === 'privacy' ? (
          <motion.div
            key="privacy"
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            className="max-w-4xl mx-auto px-4 pb-24 pt-4"
          >
            <Card className="border border-slate-200 bg-white shadow-sm overflow-hidden rounded-[10px]">
              <CardHeader className="bg-slate-50 border-b border-slate-200 pb-6 pt-6 px-8 md:px-10">
                <div className="flex justify-between items-center">
                  <CardTitle className="text-xl font-semibold flex items-center gap-3 text-slate-900 uppercase tracking-tight font-sans">
                    <Shield className="w-5 h-5 text-[#c9a227]" />
                    Privacy Policy | സ്വകാര്യതാ നയം
                  </CardTitle>
                  <Button 
                    variant="ghost" 
                    onClick={() => { window.location.hash = ''; }} 
                    className="rounded-[6px] w-9 h-9 p-0 hover:bg-slate-100 border border-slate-200 text-slate-600 transition-all"
                  >
                     <ArrowLeft className="w-4 h-4" />
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-6 pt-8 pb-8 px-8 md:px-10 text-left font-sans text-xs text-slate-700 leading-relaxed max-h-[600px] overflow-y-auto custom-scrollbar">
                <div className="space-y-2 border-b border-slate-100 pb-4">
                  <h3 className="text-sm font-bold text-slate-800">1. Introduction / ആമുഖം</h3>
                  <p>Welcome to <strong>{settings.fullName || "Highrich Community Revival Society"}</strong>. We value your privacy and trust. This policy governs how we collect, process, and safeguard your personal data to ensure transparency and security on our portal.</p>
                  <p>{settings.fullName || "ഹൈറിച്ച് കമ്മ്യൂണിറ്റി റിവൈവൽ സൊസൈറ്റി"} ലേക്ക് സ്വാഗതം. നിങ്ങളുടെ സ്വകാര്യതയും വിവരങ്ങളും സുരക്ഷിതമായി സൂക്ഷിക്കുക എന്നത് ഞങ്ങളുടെ ഉത്തരവാദിത്തമാണ്. ഞങ്ങൾ ശേഖരിക്കുന്ന വിവരങ്ങൾ എങ്ങനെ ഉപയോഗിക്കുന്നു എന്ന് ഇവിടെ വിശദീകരിക്കുന്നു.</p>
                </div>

                <div className="space-y-2 border-b border-slate-100 pb-4">
                  <h3 className="text-sm font-bold text-slate-800">2. Information We Collect / ശേഖരിക്കുന്ന വിവരങ്ങൾ</h3>
                  <p>To register and access the public registry or community support, we collect:</p>
                  <ul className="list-disc pl-5 space-y-1">
                    <li><strong>Personal Details:</strong> Full Name, Contact Number (Mobile), Email ID, Full Postal Address.</li>
                    <li><strong>Administrative Fields:</strong> Kerala Legislative Assembly Constituency (നിയമസഭാ മണ്ഡലം), District, Local Self-Government/Local Body (തദ്ദേശ സ്വയംഭരണ സ്ഥാപനം).</li>
                    <li><strong>Verification Proofs:</strong> Payment transaction ID, screenshots, and membership references.</li>
                  </ul>
                  <p>രജിസ്ട്രേഷൻ സമയത്ത് നിങ്ങളുടെ പേര്, വിലാസം, ഫോൺ നമ്പർ, ഇമെയിൽ ഐഡി, നിയമസഭാ മണ്ഡലം, തദ്ദേശ സ്ഥാപനം, സംസ്ഥാനം എന്നിവയും പെയ്മെന്റ് വിവരങ്ങളും ഞങ്ങൾ ശേഖരിക്കുന്നു.</p>
                </div>

                <div className="space-y-2 border-b border-slate-100 pb-4">
                  <h3 className="text-sm font-bold text-slate-800">3. Purpose & Data Usage / വിവരങ്ങളുടെ ഉപയോഗം</h3>
                  <p>We collect and utilize this data strictly for administrative coordination, verification of member status, organizing legal/support updates, and facilitating direct support distribution programs within HCRS Kerala.</p>
                  <p>ഈ വിവരങ്ങൾ അംഗത്വ വിവരങ്ങളുടെ പരിശോധനയ്ക്കും, സൊസൈറ്റിയുടെ വിവിധ പുനരുജ്ജീവന പദ്ധതികളുടെ ആസൂത്രണത്തിനും ഏകോപനത്തിനും മാത്രമായി ഉപയോഗിക്കുന്നു.</p>
                </div>

                <div className="space-y-2 border-b border-slate-100 pb-4">
                  <h3 className="text-sm font-bold text-slate-800">4. Data Security & Storage / വിവരങ്ങളുടെ സുരക്ഷിതത്വം</h3>
                  <p>All gathered information is hosted inside securely configured Google Cloud Firebase database systems. Access is guarded by multi-layered secure rules. We do not sell, rent, lease, or share your private data with unaffiliated third parties.</p>
                  <p>നിങ്ങൾ നൽകുന്ന വിവരങ്ങൾ ഗൂഗിൾ ക്ലൗഡ് ഫയർബേസ് സെക്യൂർ ഡാറ്റാബേസിൽ അതീവ സുരക്ഷിതമായാണ് സൂക്ഷിക്കുക. ഇത് മറ്റാർക്കും കൈമാറുകയോ ദുരുപയോഗം ചെയ്യുകയോ ഇല്ല.</p>
                </div>

                <div className="space-y-2 border-b border-slate-100 pb-4">
                  <h3 className="text-sm font-bold text-slate-800">5. Cookies & Tracking / കുക്കികൾ</h3>
                  <p>We use localized browser sessionStorage and cookie tokens to maintain secure sign-in states, remember selected languages, and prevent session timing out inside iframe-embedded spaces.</p>
                </div>

                <div className="space-y-2 pb-2">
                  <h3 className="text-sm font-bold text-slate-800">6. Revisions & Updates / നയങ്ങളിലെ മാറ്റം</h3>
                  <p>HCRS reserves the right to revise this Privacy Policy at any time. Changes will be posted dynamically to this section with an updated timestamp.</p>
                  <p>Privacy Policy-യിലുള്ള മാറ്റങ്ങൾ കാലാനുസൃതമായി ഈ പേജിൽ അപ്ഡേറ്റ് ചെയ്യുന്നതാണ്.</p>
                  <p className="text-[10px] text-slate-400 font-mono mt-4 font-bold">Last Updated: June 12, 2026</p>
                </div>
              </CardContent>
            </Card>
          </motion.div>
        ) : stage === 'terms' ? (
          <motion.div
            key="terms"
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            className="max-w-4xl mx-auto px-4 pb-24 pt-4"
          >
            <Card className="border border-slate-200 bg-white shadow-sm overflow-hidden rounded-[10px]">
              <CardHeader className="bg-slate-50 border-b border-slate-200 pb-6 pt-6 px-8 md:px-10">
                <div className="flex justify-between items-center">
                  <CardTitle className="text-xl font-semibold flex items-center gap-3 text-slate-900 uppercase tracking-tight font-sans">
                    <Scale className="w-5 h-5 text-[#c9a227]" />
                    Terms & Conditions | നിബന്ധനകളും വ്യവസ്ഥകളും
                  </CardTitle>
                  <Button 
                    variant="ghost" 
                    onClick={() => { window.location.hash = ''; }} 
                    className="rounded-[6px] w-9 h-9 p-0 hover:bg-slate-100 border border-slate-200 text-slate-600 transition-all"
                  >
                     <ArrowLeft className="w-4 h-4" />
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-6 pt-8 pb-8 px-8 md:px-10 text-left font-sans text-xs text-slate-700 leading-relaxed max-h-[600px] overflow-y-auto custom-scrollbar">
                <div className="space-y-2 border-b border-slate-100 pb-4">
                  <h3 className="text-sm font-bold text-slate-800">1. Acceptance of Terms / നിബന്ധനകളുടെ സ്വീകാര്യത</h3>
                  <p>By accessing this website, registering your profile, making dynamic payments, or interacting with HCRS portal services, you explicitly agree to follow, respect, and be governed by these Terms and Conditions.</p>
                  <p>ഈ സൊസൈറ്റി വെബ്പോർട്ടൽ ഉപയോഗിക്കുന്നതിലൂടെയും രജിസ്ട്രേഷൻ പൂർത്തിയാക്കുന്നതിലൂടെയും സൊസൈറ്റിയുടെ എല്ലാ നിബന്ധനകളും നിയമങ്ങളും നിങ്ങൾ പൂർണ്ണമനസ്സോടെ അംഗീകരിക്കുകയാണ്.</p>
                </div>

                <div className="space-y-2 border-b border-slate-100 pb-4">
                  <h3 className="text-sm font-bold text-slate-800">2. Eligibility & Membership / യോഗ്യതകൾ</h3>
                  <p>Registration and use of identity cards are strictly limited to valid citizens supportive of the core objectives of Highrich Community Revival Society (HCRS). Membership is certified post fee payment verification.</p>
                  <p>സൊസൈറ്റിയുടെ ഭവനനിർമ്മാണം/കമ്മ്യൂണിറ്റി ഉയിർത്തെഴുന്നേൽപ്പ് ലക്ഷ്യങ്ങളെ പിന്താങ്ങുന്നവർക്ക് മാത്രമാണ് രജിസ്ട്രേഷനും തിരിച്ചറിയൽ കാർഡും ലഭിക്കാൻ അർഹതയുള്ളത്.</p>
                </div>

                <div className="space-y-2 border-b border-slate-100 pb-4">
                  <h3 className="text-sm font-bold text-slate-800">3. Integrity of Submitted Data / സത്യസന്ധത</h3>
                  <p>Users must submit accurate, legitimate, and correct values. If HCRS administrators detect fabricated images, incorrect transaction IDs, mismatched addresses, or fraudulent claims, the user profile is permanently blacklisted, blocked, and marked "disabled" without a refund.</p>
                  <p>രജിസ്ട്രേഷൻ ഫോമിൽ നിങ്ങൾ നൽകുന്ന വിവരങ്ങൾ സത്യസന്ധവും പൂർണ്ണവുമായിരിക്കണം. ഏതെങ്കിലും രീതിയിൽ തെറ്റായ വിവരങ്ങളോ വ്യാജ ട്രാൻസാക്ഷൻ ഐഡികളോ സമർപ്പിക്കുന്നത് മെമ്പർഷിപ്പ് ശാശ്വതമായി റദ്ദാക്കപ്പെടുന്നതിന് കാരണമാകും.</p>
                </div>

                <div className="space-y-2 border-b border-slate-100 pb-4">
                  <h3 className="text-sm font-bold text-slate-800">4. Payment Processing & Fees / പേയ്മെന്റ് വിവരങ്ങൾ</h3>
                  <p>Administrative and registry processing levies are processed through secure digital payment integrations (such as Razorpay). Users must follow security guidelines during active sessions and double-check bank debits.</p>
                  <p>അംഗത്വ വിവര പരിശോധനാ ഫീസുകൾ സെക്യൂർ പേയ്മെന്റ് ഗേറ്റ്വേകൾ വഴിയാണ് അടക്കേണ്ടത്. ഇത് പൂർണ്ണമായും നിയമാനുസൃതമായിരിക്കും.</p>
                </div>

                <div className="space-y-2 border-b border-slate-100 pb-4">
                  <h3 className="text-sm font-bold text-slate-800">5. Limitation of Liability / ബാധ്യത പരിധി</h3>
                  <p>HCRS, its technical developers, or administrators shall not be held liable for temporary system outages, Firestore internet connection failures, server shutdowns, or standard internet downtime experienced by users.</p>
                </div>

                <div className="space-y-2 pb-2">
                  <h3 className="text-sm font-bold text-slate-800">6. Governing Law & Jurisdiction / നിയമപരിധി</h3>
                  <p>These terms and all operational decisions of HCRS shall be governed by, interpreted, and governed under the laws of Kerala, India. Any disputes are solely subject to the courts of Kerala jurisdiction.</p>
                  <p>എല്ലാത്തരം തർക്കങ്ങളും തൃശ്ശൂർ / കേരള നിയമപരിധിയിൽ മാത്രം വരുന്നതായിരിക്കും.</p>
                  <p className="text-[10px] text-slate-400 font-mono mt-4 font-bold">Last Updated: June 12, 2026</p>
                </div>
              </CardContent>
            </Card>
          </motion.div>
        ) : stage === 'refund' ? (
          <motion.div
            key="refund"
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            className="max-w-4xl mx-auto px-4 pb-24 pt-4"
          >
            <Card className="border border-slate-200 bg-white shadow-sm overflow-hidden rounded-[10px]">
              <CardHeader className="bg-slate-50 border-b border-slate-200 pb-6 pt-6 px-8 md:px-10">
                <div className="flex justify-between items-center">
                  <CardTitle className="text-xl font-semibold flex items-center gap-3 text-slate-900 uppercase tracking-tight font-sans">
                    <Coins className="w-5 h-5 text-[#c9a227]" />
                    Refund & Cancellation | റീഫണ്ട് നയം
                  </CardTitle>
                  <Button 
                    variant="ghost" 
                    onClick={() => { window.location.hash = ''; }} 
                    className="rounded-[6px] w-9 h-9 p-0 hover:bg-slate-100 border border-slate-200 text-slate-600 transition-all"
                  >
                     <ArrowLeft className="w-4 h-4" />
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-6 pt-8 pb-8 px-8 md:px-10 text-left font-sans text-xs text-slate-700 leading-relaxed max-h-[600px] overflow-y-auto custom-scrollbar">
                <div className="space-y-2 border-b border-slate-100 pb-4">
                  <h3 className="text-sm font-bold text-slate-800">1. Strict No-Refund Policy / മാറ്റമില്ലാത്ത റീഫണ്ട് നയം</h3>
                  <p><strong>HIGHRICH COMMUNITY REVIVAL SOCIETY (HCRS)</strong> is a mutual volunteer-supported community revival platform. Registered members contribute administrative expenses, validation charges, and profile maintenance processing fees to set up the secure database directory.</p>
                  <p>Therefore, <strong>all payments, registry fee submissions (₹200), structural database renewals, or operator quota charges are strictly final, non-refundable, and non-reversible.</strong></p>
                  <p>സൊസൈറ്റി നൽകുന്ന വിവര പരിശോധന സേവനങ്ങൾ അടിസ്ഥാനമാക്കിയാണ് പേയ്മെന്റുകൾ നടക്കുന്നത്. അതിനാൽ അടച്ച രജിസ്ട്രേഷൻ ഫീസ് (₹200), മറ്റ് ഭരണപരമായ ചാർജ്ജുകൾ എന്നിവ **യാതൊരു കാരണവശാലും റീഫണ്ട് ചെയ്യുന്നതല്ല**.</p>
                </div>

                <div className="space-y-2 border-b border-slate-100 pb-4">
                  <h3 className="text-sm font-bold text-slate-800">2. Cancellation of Membership / കാൻസലേഷൻ വ്യവസ്ഥകൾ</h3>
                  <p>Once a registration is submitted and payment is recorded on our gateway, you cannot cancel the transaction or seek reversal of registration. Members may request the removal/hiding of their profile from active public viewing by raising a support query, but no fee will be returned.</p>
                  <p>നിങ്ങൾ സൊസൈറ്റി പ്ലാറ്റ്‌ഫോമിൽ ലിസ്റ്റ് ചെയ്ത വിവരങ്ങൾ ഒഴിവാക്കാൻ ആഗ്രഹിക്കുന്നുവെങ്കിൽ, സപ്പോർട്ട് ചാനൽ വഴി അപേക്ഷ സമർപ്പിക്കാം. എന്നാൽ ഫീസ് തിരികെ ലഭിക്കില്ല.</p>
                </div>

                <div className="space-y-2 border-b border-slate-100 pb-4">
                  <h3 className="text-sm font-bold text-slate-800">3. Failed & Duplicate Transactions / നെറ്റ്‌വർക്ക് പരാജയങ്ങൾ</h3>
                  <p>If money was successfully debited from your card/bank account but the registry status failed to activate due to Firestore quota exceedance or internet interruption:</p>
                  <ul className="list-disc pl-5 space-y-1">
                    <li>Send of copy of your bank debit SMS or screenshot to <strong>{settings.email}</strong>.</li>
                    <li>Specify the registered Mobile Number used in the form.</li>
                    <li>We will inspect the backend logs and your payment status within 7 working days to activate the profile.</li>
                  </ul>
                  <p>തുക കുറയുകയും രജിസ്ട്രേഷൻ പൂർണ്ണമാകാതിരിക്കുകയും ചെയ്താൽ ബാങ്ക് സ്റ്റേറ്റ്‌മെന്റും വിവരങ്ങളുമായി ഞങ്ങളുടെ സപ്പോർട്ട് ഇമെയിൽ വിലാസത്തിൽ (<strong>{settings.email}</strong>) ബന്ധപ്പെടുക. ഞങ്ങൾ പരിശോധിച്ചു ഉടൻ തന്നെ കാർഡ് ആക്ടീവ് ആക്കി നൽകുന്നതാണ്.</p>
                </div>

                <div className="space-y-2 pb-2">
                  <h3 className="text-sm font-bold text-slate-800">4. Gateway Terms / ഗേറ്റ്‌വേ റെഗുലേഷൻസ്</h3>
                  <p>All automated online payments are processed securely via Authorized Payment Gateways. Refunds or transaction settlement rules are bound strictly to their system rules in coordination with Reserve Bank of India guidelines.</p>
                  <p className="text-[10px] text-slate-400 font-mono mt-4 font-bold">Last Updated: June 12, 2026</p>
                </div>
              </CardContent>
            </Card>
          </motion.div>
        ) : stage === 'contact' ? (
          <motion.div
            key="contact"
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            className="max-w-4xl mx-auto px-4 pb-24 pt-4"
          >
            <Card className="border border-slate-200 bg-white shadow-sm overflow-hidden rounded-[10px]">
              <CardHeader className="bg-slate-50 border-b border-slate-200 pb-6 pt-6 px-8 md:px-10">
                <div className="flex justify-between items-center">
                  <CardTitle className="text-xl font-semibold flex items-center gap-3 text-slate-900 uppercase tracking-tight font-sans">
                    <Phone className="w-5 h-5 text-[#c9a227]" />
                    Contact Us | ഞങ്ങളെ ബന്ധപ്പെടുക
                  </CardTitle>
                  <Button 
                    variant="ghost" 
                    onClick={() => { window.location.hash = ''; }} 
                    className="rounded-[6px] w-9 h-9 p-0 hover:bg-slate-100 border border-slate-200 text-slate-600 transition-all"
                  >
                     <ArrowLeft className="w-4 h-4" />
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-6 pt-8 pb-8 px-8 md:px-10 text-left font-sans text-xs text-slate-755 leading-relaxed">
                <p className="border-b border-slate-100 pb-4">If you have any doubts, require registration support, or need guidance on membership updates, please reach out to us during official hours.</p>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 pt-2">
                  <div className="space-y-4">
                    <div className="flex gap-4 items-start pb-4 border-b border-slate-50">
                      <div className="w-8 h-8 rounded-[6px] bg-[#1a2b5c]/5 text-[#1a2b5c] flex items-center justify-center shrink-0">
                        <MapPin className="w-4 h-4 text-[#c9a227]" />
                      </div>
                      <div>
                        <h4 className="font-bold text-slate-800 text-[10px] uppercase tracking-wider">Office Address / വിലാസം</h4>
                        <p className="text-slate-600 text-xs mt-1 leading-relaxed">{settings.address || "HCRS Central Committee Office, Kerala, India"}</p>
                      </div>
                    </div>

                    <div className="flex gap-4 items-start pb-4 border-b border-slate-50">
                      <div className="w-8 h-8 rounded-[6px] bg-[#1a2b5c]/5 text-[#1a2b5c] flex items-center justify-center shrink-0">
                        <Phone className="w-4 h-4" />
                      </div>
                      <div>
                        <h4 className="font-bold text-slate-800 text-[10px] uppercase tracking-wider">Helpline Number / ഫോൺ</h4>
                        <p className="text-slate-600 text-xs mt-1 leading-relaxed font-semibold">{settings.phone}</p>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-4">
                    <div className="flex gap-4 items-start pb-4 border-b border-slate-50">
                      <div className="w-8 h-8 rounded-[6px] bg-[#1a2b5c]/5 text-[#1a2b5c] flex items-center justify-center shrink-0">
                        <Mail className="w-4 h-4 text-[#c9a227]" />
                      </div>
                      <div>
                        <h4 className="font-bold text-slate-800 text-[10px] uppercase tracking-wider">Email Address / ഇമെയിൽ</h4>
                        <p className="text-slate-600 text-xs mt-1 font-semibold">{settings.email}</p>
                      </div>
                    </div>

                    <div className="flex gap-4 items-start pb-4 border-b border-slate-50">
                      <div className="w-8 h-8 rounded-[6px] bg-[#1a2b5c]/5 text-[#1a2b5c] flex items-center justify-center shrink-0">
                        <Globe className="w-4 h-4" />
                      </div>
                      <div>
                        <h4 className="font-bold text-slate-800 text-[10px] uppercase tracking-wider">Society Portal / വെബ്സൈറ്റ്</h4>
                        <p className="text-slate-600 text-xs mt-1 font-semibold">{settings.website || window.location.origin}</p>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="bg-slate-50 border border-slate-200 p-4 rounded-[8px] mt-6 flex gap-3 items-start">
                  <Info className="w-4 h-4 text-[#1a2b5c] shrink-0 mt-0.5" />
                  <div>
                    <h5 className="font-bold text-slate-800 text-[10px] uppercase tracking-wider">Operational Hours / പ്രവൃത്തി സമയം</h5>
                    <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                      Our official support team operates from <strong>Monday to Saturday (09:30 AM to 05:30 PM IST)</strong>. We are closed on Sundays and Public Holidays.
                      <br/>
                      പ്രവൃത്തി സമയം: തിങ്കൾ മുതൽ ശനി വരെ രാവിലെ 09:30 മുതൽ വൈകുന്നേരം 05:30 വരെ. ഞായറാഴ്ച അവധിയായിരിക്കും.
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
