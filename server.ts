import { createMainAdminGuard } from './src/lib/adminRequestGuard.js';
import { isMainAdminAccount, getDistrictAdminDistrict } from './src/lib/adminAccess.js';
import { isDistrictMatch, DISTRICTS, DISTRICT_SLUGS } from './src/lib/districtUtils.js';
import express from "express";
import path from "path";
import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";
import fs from "fs";
import { google } from "googleapis";
import Razorpay from "razorpay";
import crypto from "crypto";
import admin from "firebase-admin";
import { db as clientDb } from "./src/lib/firebase.js";
import { collection, getDocs, getDoc, doc, updateDoc, setDoc, query, where, limit, serverTimestamp } from "firebase/firestore";
import {
  getPaymentPersistencePlan,
  getRazorpayReceiptDocumentId,
  memberHasAppliedPayment,
  classifyCapturedRegistrationCandidates
} from "./src/lib/paymentReceiptInvariants.js";
import { generateNewMembershipId, getAssemblyCode, getDistrictCode } from "./src/constants.js";
import { INDIA_STATE_CODES } from "./src/data/indiaLocations.js";
import { geoNeedsFix, normalizeDistrict, normalizeConstituency, districtOfConstituency } from "./src/lib/geo.js";

// In-memory cache for fast members retrieval
let membersMemoryCache: { data: any[]; timestamp: number } | null = null;
let claimsMemoryCache: { data: any[]; timestamp: number } | null = null;
const CACHE_TTL_MS = 2 * 60 * 1000; // 2 minutes cache TTL

dotenv.config();

// Initialize Firebase Admin SDK for server-side verified database writes
if (!admin.apps.length) {
  try {
   admin.initializeApp({
  credential: admin.credential.cert(JSON.parse((process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.GOOGLE_SERVICE_ACCOUNT_JSON || "").replace(/\\n/g, "\\n"))),
  projectId: "hcrs-membership"
}); 
    console.log("[Firebase Admin] Initialized successfully for project hcrs-membership");
  } catch (adminInitErr) {
    console.warn("[Firebase Admin] Initialization notice:", adminInitErr);
  }
}

const dbAdmin = admin.apps.length ? admin.firestore() : null;

const cleanTenDigitMobile = (value: any) => String(value || '').replace(/\D/g, '').slice(-10);

const sanitizeRegistrationProfile = (raw: any) => ({
  name: String(raw?.name || '').trim(),
  mobile: cleanTenDigitMobile(raw?.mobile),
  email: String(raw?.email || '').trim().toLowerCase(),
  dob: String(raw?.dob || '').trim(),
  gender: String(raw?.gender || '').trim(),
  bloodGroup: String(raw?.bloodGroup || '').trim(),
  address: String(raw?.address || '').trim(),
  postOffice: String(raw?.postOffice || '').trim(),
  pincode: String(raw?.pincode || '').replace(/\D/g, '').slice(0, 6),
  state: String(raw?.state || 'Kerala').trim(),
  district: String(raw?.district || '').trim(),
  assemblyConstituency: String(raw?.assemblyConstituency || '').trim(),
  sponsorName: String(raw?.sponsorName || '').trim(),
  sponsorMobile: cleanTenDigitMobile(raw?.sponsorMobile)
});

const isCompleteRegistrationProfile = (profile: any) => Boolean(
  profile.name.length >= 2 && /^\d{10}$/.test(profile.mobile) &&
  profile.gender && profile.bloodGroup && profile.address.length >= 3 &&
  profile.postOffice.length >= 2 && /^\d{6}$/.test(profile.pincode) &&
  profile.state && profile.district && profile.assemblyConstituency
);

const finalizePreparedRegistration = async ({
  uid, paymentId, orderId, capturedAt, receiptNo, method = 'Razorpay', source
}: {
  uid: string; paymentId: string; orderId: string; capturedAt: Date;
  receiptNo: string; method?: string; source: string;
}) => {
  if (!dbAdmin) throw new Error('Payment database is unavailable');
  const attemptRef = dbAdmin.collection('registration_attempts').doc(uid);
  const attemptSnap = await attemptRef.get();
  if (!attemptSnap.exists) throw new Error('Registration profile checkpoint is missing');
  const profile = sanitizeRegistrationProfile((attemptSnap.data() || {}).profile || {});
  if (!isCompleteRegistrationProfile(profile)) throw new Error('Registration profile checkpoint is incomplete');

  const duplicateMobile = await dbAdmin.collection('users').where('mobile', '==', profile.mobile).limit(10).get();
  const conflictingMember = duplicateMobile.docs.find(doc => doc.id !== uid && String((doc.data() || {}).membershipId || '').trim());
  if (conflictingMember) throw new Error('This mobile is already linked to another membership');

  const userRef = dbAdmin.collection('users').doc(uid);
  const totalsRef = dbAdmin.collection('system').doc('totals');
  const paymentRef = dbAdmin.collection('payments').doc(paymentId);
  const receiptRef = userRef.collection('receipts').doc(getRazorpayReceiptDocumentId(paymentId));
  const safeCapturedAt = Number.isNaN(capturedAt.getTime()) ? new Date() : capturedAt;
  const expiry = new Date(safeCapturedAt);
  expiry.setFullYear(expiry.getFullYear() + 1);

  return dbAdmin.runTransaction(async transaction => {
    const [userSnap, totalsSnap, paymentSnap, receiptSnap] = await Promise.all([
      transaction.get(userRef), transaction.get(totalsRef), transaction.get(paymentRef), transaction.get(receiptRef)
    ]);
    const existing: any = userSnap.exists ? userSnap.data() || {} : {};
    const existingPayment: any = paymentSnap.exists ? paymentSnap.data() || {} : {};
    if (existing.membershipId && !memberHasAppliedPayment(existing, paymentId)) {
      throw new Error('Registration payment cannot be applied to an existing different membership');
    }
    if (existingPayment.memberId && existingPayment.memberId !== uid) {
      throw new Error('Payment is already linked to another member');
    }

    let serialNo = Number(existing.serialNo || 0);
    let membershipId = String(existing.membershipId || existing.memberId || '');
    if (!membershipId) {
      serialNo = Number(totalsSnap.exists ? totalsSnap.data()?.count : 1000) + 1;
      const stateCode = INDIA_STATE_CODES[profile.state] || 'KL';
      membershipId = generateNewMembershipId(profile.district, profile.assemblyConstituency, serialNo, stateCode);
      transaction.set(totalsRef, { count: serialNo }, { merge: true });
    }

    const districtCode = getDistrictCode(profile.district).toUpperCase();
    const constituencyCode = getAssemblyCode(profile.assemblyConstituency).toUpperCase();
    transaction.set(userRef, {
      uid, ...profile, membershipId, serialNo,
      status: 'active', isApproved: true, isPaid: true, role: existing.role || 'member',
      // The full registration form (all required details) was completed before payment.
      mustCompleteProfile: false, profileCompleted: true,
      photoUrl: existing.photoUrl || '', waStatus: existing.waStatus || 'Pending',
      stateCode: INDIA_STATE_CODES[profile.state] || 'KL', districtCode, constituencyCode,
      membership_type: existing.membership_type || 'ADHOC_MEMBER', isQuotaCounted: existing.isQuotaCounted === true,
      registrationDate: existing.registrationDate || admin.firestore.Timestamp.fromDate(safeCapturedAt),
      expiryDate: admin.firestore.Timestamp.fromDate(expiry), renewalPending: false,
      paymentAmount: 200, paymentId, orderId, transactionId: paymentId,
      paymentTime: safeCapturedAt.toISOString(), paymentMethod: method,
      paymentStatus: 'PAYMENT_VERIFIED', receiptNumber: receiptNo,
      registrationPaymentId: paymentId, registrationOrderId: orderId,
      registrationReceiptNumber: receiptNo, registrationPaymentTime: safeCapturedAt.toISOString(),
      registrationPaymentStatus: 'PAYMENT_VERIFIED', paymentVerifiedAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    transaction.set(paymentRef, {
      paymentId, orderId, amount: 200, currency: 'INR', paymentType: 'registration',
      memberId: uid, membershipId, name: profile.name, mobile: profile.mobile,
      status: 'SUCCESS', paymentStatus: 'PAYMENT_VERIFIED',
      paymentDate: safeCapturedAt.toISOString().split('T')[0], paymentTime: safeCapturedAt.toISOString(),
      method, source, verifiedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    if (!receiptSnap.exists) transaction.set(receiptRef, {
      receiptNo, receiptType: 'Membership Fee', receiptLabel: 'Membership Registration Receipt',
      amount: 200, paymentId, orderId, transactionId: paymentId,
      paymentTime: safeCapturedAt.toISOString(), paymentMethod: method,
      paymentStatus: 'PAYMENT_VERIFIED', status: 'Paid',
      paymentDate: safeCapturedAt.toISOString().split('T')[0],
      createdAt: admin.firestore.FieldValue.serverTimestamp(), memberId: membershipId, source
    }, { merge: true });
    transaction.set(attemptRef, {
      status: 'COMPLETED', paymentId, orderId, membershipId,
      completedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    return { uid, membershipId, serialNo, receiptNumber: receiptNo, alreadyFinalized: Boolean(existing.membershipId) };
  });
};

export const app = express();
export const handler = (req: any, res: any) => app(req, res);
const PORT = 3000;

app.use(express.json({
  verify: (req: any, _res, buffer) => {
    if (req.originalUrl?.includes('/razorpay/webhook')) {
      req.rawBody = Buffer.from(buffer);
    }
  }
}));

// Normalize request URL for Vercel serverless environments where /api prefix might be stripped
if (process.env.VERCEL) {
  app.use((req, _res, next) => {
    if (req.url && !req.url.startsWith('/api')) {
      req.url = '/api' + req.url;
    }
    next();
  });
}

// Main-console APIs require a verified main-admin identity, never a URL or cached flag.
app.use(createMainAdminGuard({
  available: () => Boolean(dbAdmin),
  verifyToken: token => admin.auth().verifyIdToken(token),
  loadProfile: async uid => {
    const profile = await dbAdmin!.collection('users').doc(uid).get();
    return profile.exists ? profile.data() || null : null;
  }
}));

// Setup Gemini SDK securely
// Gemini is optional for the API runtime. Do not let a missing AI key crash
// the whole Vercel function (including Razorpay and Firestore endpoints).
const geminiApiKey = (process.env.GEMINI_API_KEY || '').trim();
const ai = geminiApiKey
  ? new GoogleGenAI({
      apiKey: geminiApiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    })
  : null;

  // Server-side fallback Malayalam FAQ generator when Gemini API hits sandbox quotas
  function generateServerFallbackResponse(userQuery: string, member: any, orgSettings?: any): string {
    const query = (userQuery || "").toLowerCase().trim();
    const isMatch = (keywords: string[]) => keywords.some(k => query.includes(k));

    // Exact and approximate matched Q&A pairs requested by user
    if (query.includes('how can i become a member') || query.includes('how to join') || query.includes('become a member')) {
      return `You can apply through the official HCRS website membership registration page.`;
    }
    if (query.includes('എങ്ങനെ മെമ്പർ ആകാം') || query.includes('എങ്ങനെ അംഗമാകാം') || query.includes('എങ്ങനെ ചേരാം')) {
      return `ഔദ്യോഗിക HCRS വെബ്സൈറ്റിലെ Membership Registration വഴി അപേക്ഷിക്കാം.`;
    }
    if (query.includes('ഫീസ് എത്രയാണ്') || query.includes('മെമ്പർഷിപ്പ് ഫീസ്') || query.includes('membership fee') || query.includes('registration fee')) {
      return `HCRS മെമ്പർഷിപ്പ് രജിസ്ട്രേഷൻ ഫീസ് ₹200 ആണ്.`;
    }
    if (query.includes('ആർക്കെല്ലാം കഴിയും') || query.includes('മെമ്പർഷിപ്പ് എടുക്കാൻ ആർക്കെല്ലാം') || query.includes('who can join')) {
      return `ഹൈക്കുറിച്ച് കമ്മ്യൂണിറ്റിയുമായി ബന്ധപ്പെട്ട ആർക്കും HCRS മെമ്പർഷിപ്പ് എടുക്കാവുന്നതാണ്.`;
    }
    if (query.includes('കാലത്തേക്ക് സാധുവാണ്') || query.includes('കാലാവധി എത്ര') || query.includes('ഹൗ ലോങ്ങ് ഈസ് മെമ്പർഷിപ്പ്') || query.includes('how long is membership valid')) {
      return `മെമ്പർഷിപ്പ് ഒരു വർഷത്തേക്കാണ്. ഓരോ വർഷവും ₹100 നൽകി Renewal ചെയ്യേണ്ടതാണ്.`;
    }
    if (query.includes('എന്തൊക്കെ വിവരങ്ങൾ വേണം') || query.includes('രജിസ്റ്റർ ചെയ്യാൻ എന്തൊക്കെ വേണം') || query.includes('what details are needed to register') || query.includes('requirements for membership')) {
      return `പേര്, മൊബൈൽ നമ്പർ, ജില്ല, മണ്ഡലം എന്നീ വിവരങ്ങൾ മാത്രം നൽകുക.`;
    }
    if (query.includes('ഫീസ് എങ്ങനെ അടയ്ക്കാം') || query.includes('എങ്ങനെ ഫീസ് അടയ്ക്കാം') || query.includes('how to pay membership fee') || query.includes('how to pay fee')) {
      return `Registration Form-ൽ കാണുന്ന QR Code Scan ചെയ്ത് Payment നടത്തുക.`;
    }
    if (query.includes('ചെയ്ത ശേഷം എന്താണ് ചെയ്യേണ്ടത്') || query.includes('രസീത് നൽകിയ ശേഷം') || query.includes('what to do after payment') || query.includes('after paying fee')) {
      return `Transaction ID, Date, Time എന്നിവ ഫോമിൽ നൽകി Submit ചെയ്യണം.`;
    }
    if (query.includes('ഉടനെ മെമ്പർഷിപ്പ് ലഭിക്കുമോ') || query.includes('പെട്ടെന്ന് അപ്രൂവ് ആകുമോ') || query.includes('will i get membership immediately')) {
      return `ഇല്ല. ആദ്യം അഡ്മിൻ പരിശോധനയും Approval-വും പൂർത്തിയാകണം.`;
    }
    if (query.includes('എങ്ങനെ ലോഗിൻ ചെയ്യാം') || query.includes('എങ്ങനെ login ചെയ്യാം') || query.includes('how to login after approval')) {
      return `നിങ്ങളുടെ Mobile Number Username ആയി ഉപയോഗിക്കുക.\n\nPassword:\n123456`;
    }
    if (query.includes('എങ്ങനെ ഐഡി കാർഡ് കാണാം') || query.includes('ഐഡി കാർഡ് എങ്ങനെ ലഭിക്കും') || query.includes('how to view membership card') || query.includes('how to download id card') || query.includes('എനിക്ക് മെമ്പർഷിപ്പ് കാർഡ് എങ്ങനെ ലഭിക്കും')) {
      return `Mobile Number, Password ഉപയോഗിച്ച് Login ചെയ്താൽ Digital Membership Card കാണാം.`;
    }
    if (query.includes('website address') || query.includes('വെബ്സൈറ്റ് അഡ്രസ്') || query.includes('hcrs website link') || query.includes('വെബ്‌സൈറ്റ് എന്താണ്')) {
      return `Website സന്ദർശിക്കാൻ:\nwww.hcrs.in`;
    }
    if (query.includes('കേസുമായി ബന്ധപ്പെട്ട') || query.includes('കേസ് വിവരങ്ങൾ എവിടെ') || query.includes('where to see case updates') || query.includes('where to find court updates')) {
      return `Website Home Page-ൽ പ്രധാനപ്പെട്ട Updates പ്രസിദ്ധീകരിക്കുന്നതാണ്.`;
    }
    if (query.includes('revival updates') || query.includes('റിവൈവൽ അപ്ഡേറ്റ്') || query.includes('where to find revival updates')) {
      return `Home Page, Official Announcements Section, News Updates Section എന്നിവ പരിശോധിക്കുക.`;
    }
    if (query.includes('member financial information registry എന്താണ്') || query.includes('ഫിനാൻഷ്യൽ ഇൻഫർമേഷൻ രജിസ്ട്രി എന്താണ്') || query.includes('what is member financial information registry')) {
      return `Highrich Community അംഗങ്ങളുടെ സാമ്പത്തിക വിവരങ്ങൾ ശേഖരിക്കുന്ന സംവിധാനമാണ്.`;
    }
    if (query.includes('എന്തിനാണ് ഈ വിവരങ്ങൾ ശേഖരിക്കുന്നത്') || query.includes('എന്തിനാണ് സാമ്പത്തിക വിവരങ്ങൾ') || query.includes('why collect financial data')) {
      return `ഭാവിയിൽ സാഹചര്യം അനുകൂലമായാൽ അംഗങ്ങളുടെ സാമ്പത്തിക സ്ഥിതിയും ആവശ്യകതകളും മുൻഗണനകളും മനസ്സിലാക്കുന്നതിനായാണ് വിവരശേഖരണം.`;
    }
    if (query.includes('financial information registry എവിടെ') || query.includes('രജിസ്ട്രി എവിടെയാണ്') || query.includes('where is financial registry')) {
      return `Website-ൽ "Member Financial Information Registry" എന്ന Menu-ൽ ലഭ്യമാണ്.`;
    }
    if (query.includes('എന്തൊക്കെ വിവരങ്ങൾ നൽകാം') || query.includes('ഫിനാൻഷ്യൽ വിവരങ്ങൾ എന്തൊക്കെ നൽകണം') || query.includes('what info can be submitted in financial registry')) {
      return `നിങ്ങളുടെ Highrich സംബന്ധമായ സാമ്പത്തിക വിവരങ്ങളും കുടുംബത്തിലെ പരമാവധി മൂന്ന് അംഗങ്ങളുടെ വിവരങ്ങളും ചേർക്കാം.`;
    }
    if (query.includes('വിവരങ്ങൾ നൽകുന്നത് നിർബന്ധമാണോ') || query.includes('നിർബന്ധമാണോ') || query.includes('is it compulsory to submit financial data')) {
      return `നിർബന്ധമല്ല. എന്നാൽ കൃത്യമായ ഡാറ്റ ലഭിക്കുന്നത് ഭാവി ആസൂത്രണങ്ങൾക്ക് സഹায়കരമാണ്.`;
    }
    if (query.includes('പണം ലഭിക്കുമോ') || query.includes('സബ്മിറ്റ് ചെയ്താൽ പണം തിരികെ കിട്ടുമോ') || query.includes('will i get money back') || query.includes('will i receive payments after registry')) {
      return `ഇല്ല. ഇത് വിവരശേഖരണ സംവിധാനം മാത്രമാണ്. ഇത് ഒരു Payment Guarantee അല്ല.`;
    }
    if (query.includes('is hcrs a company') || query.includes('hcrs a company')) {
      return `No. HCRS is a registered society and not a company.`;
    }
    if (query.includes('hcrs ഒരു കമ്പനിയാണോ') || query.includes('കമ്പനിയാണോ')) {
      return `അല്ല. HCRS ഒരു രജിസ്റ്റർ ചെയ്ത സൊസൈറ്റിയാണ്.`;
    }
    if (query.includes('what are the benefits of membership') || query.includes('benefits of membership') || query.includes('membership benefits')) {
      return `Members receive access to community programs, welfare initiatives, digital ID cards, and society activities.`;
    }
    if (query.includes('മെമ്പർഷിപ്പിന്റെ ഗുണങ്ങൾ') || query.includes('ഗുണങ്ങൾ എന്തൊക്കെയാണ്') || query.includes('ഗുണങ്ങൾ എന്ത്')) {
      return `വെൽഫെയർ പദ്ധതികൾ, കമ്മューണിറ്റി പ്രവർത്തനങ്ങൾ, ഡിജിറ്റൽ ഐഡി കാർഡ്, സൊസൈറ്റി പ്രവർത്തനങ്ങളിൽ പങ്കാളിത്തം എന്നിവ ലഭിക്കും.`;
    }
    if (query.includes('can i change my mobile number') || query.includes('change my mobile number') || query.includes('change mobile number')) {
      return `No. Mobile numbers can only be changed by authorized administrators.`;
    }
    if (query.includes('മൊബൈൽ നമ്പർ എനിക്ക് മാറ്റാനാകുമോ') || query.includes('മൊബൈൽ നമ്പർ മാറ്റാൻ') || query.includes('ഫോൺ നമ്പർ മാറ്റാൻ')) {
      return `ഇല്ല. അധികൃത അഡ്മിന്മാർക്ക് മാത്രമേ മാറ്റാൻ കഴിയൂ.`;
    }
    if (query.includes('can i change my name') || query.includes('change my name') || query.includes('can i change name')) {
      return `No. Name changes require administrator verification.`;
    }
    if (query.includes('പേര് മാറ്റാനാകുമോ') || query.includes('പേര് മാറ്റാൻ') || query.includes('പേര് തിരുത്താൻ')) {
      return `ഇല്ല. അഡ്മിൻ പരിശോധനയ്ക്ക് ശേഷമേ മാറ്റം സാധ്യമാകൂ.`;
    }
    if (query.includes('member financial information registry') || query.includes('financial information registry') || query.includes('information registry')) {
      return `It is a data collection system used to understand member financial situations and welfare requirements.`;
    }
    if (query.includes('is it a claim settlement system') || query.includes('is it a claim settlement') || query.includes('claim settlement system')) {
      return `No. It is only an information registry and not a payment settlement platform.`;
    }
    if (query.includes('ഇത് ക്ലെയം സെറ്റിൽമെന്റ് സംവിധാനമാണോ') || query.includes('ഇത് ക്ലെയിം സെറ്റിൽമെന്റ്') || query.includes('ക്ലെയിം സെറ്റിൽമെന്റ് സംവിധാനം')) {
      return `അല്ല. ഇത് വിവര ശേഖരണ സംവിധാനം മാത്രമാണ്.`;
    }
    if (query.includes('does hcrs guarantee any payment') || query.includes('guarantee any payment') || query.includes('guarantee payment')) {
      return `No. HCRS does not guarantee any payment or financial recovery.`;
    }
    if (query.includes('hcrs പണം ഉറപ്പ് നൽകുമോ') || query.includes('പണം ഉറപ്പ് നൽകുമോ') || query.includes('തുക ഉറപ്പ് നൽകുമോ')) {
      return `ഇല്ല. HCRS ഒരു സാമ്പത്തിക തിരിച്ചടവും ഉറപ്പ് നൽകുന്നില്ല.`;
    }
    if (query.includes('role of district committees') || query.includes('district committee role') || query.includes('district committees')) {
      return `District Committees coordinate membership, welfare activities, and local programs.`;
    }
    if (query.includes('ജില്ലാ കമ്മിറ്റിയുടെ ചുമതല') || query.includes('ജില്ലാ കമ്മിറ്റി')) {
      return `മെമ്പർഷിപ്പ്, വെൽഫെയർ പ്രവർത്തനങ്ങൾ, പ്രാദേശിക പരിപാടികൾ എന്നിവ ഏകോപിപ്പിക്കുന്നു.`;
    }
    if (query.includes('role of mandalam committees') || query.includes('mandalam committee role') || query.includes('mandalam committees')) {
      return `Mandalam Committees coordinate local members and field-level activities.`;
    }
    if (query.includes('മണ്ഡലം കമ്മിറ്റിയുടെ ചുമതല') || query.includes('മണ്ഡലം കമ്മിറ്റി')) {
      return `പ്രാദേശിക അംഗങ്ങളെയും പ്രവർത്തനങ്ങളെയും ഏകോപിപ്പിക്കുന്നു.`;
    }
    if (query.includes('does hcrs provide legal advice') || query.includes('provide legal advice') || query.includes('legal advice')) {
      return `No. Please consult a qualified advocate for legal advice.`;
    }
    if (query.includes('hcrs നിയമോപദേശം നൽകുമോ') || query.includes('നിയമോപദേശം')) {
      return `ഇല്ല. നിയമോപദേശത്തിന് യോഗ്യനായ അഭിഭാഷകനെ സമീപിക്കുക.`;
    }
    if (query.includes('how can i contact hcrs') || query.includes('how to contact hcrs') || query.includes('contact hcrs')) {
      return `Contact your District Committee or use the official website contact page.`;
    }
    if (query.includes('hcrs-നെ എങ്ങനെ ബന്ധപ്പെടാം') || query.includes('എങ്ങനെ ബന്ധപ്പെടാം')) {
      return `ജില്ലാ കമ്മിറ്റിയെയോ ഔദ്യോഗിക വെബ്സൈറ്റിലെ Contact Page-യെയോ ഉപയോഗിക്കുക.`;
    }
    if (query.includes('does hcrs conduct welfare activities') || query.includes('conduct welfare activities') || query.includes('welfare activities')) {
      return `Yes. HCRS supports welfare, education, medical assistance, and community service initiatives.`;
    }
    if (query.includes('hcrs വെൽഫെയർ പ്രവർത്തനങ്ങൾ നടത്തുന്നുണ്ടോ') || query.includes('വെൽഫെയർ പ്രവർത്തനം')) {
      return `ഉണ്ട്. വിദ്യാഭ്യാസം, ആരോഗ്യസഹായം, വെൽഫെയർ പ്രവർത്തനങ്ങൾ എന്നിവ നടത്തുന്നു.`;
    }
    if (query.includes('what is the mission of hcrs') || query.includes('mission of hcrs') || query.includes('mission')) {
      return `To support affected families, strengthen the community, and promote lawful community development.`;
    }
    if (query.includes('hcrs-ന്റെ ദൗത്യം') || query.includes('ദൗത്യം എന്താണ്')) {
      return `ബാധിത കുടുംബങ്ങളെ പിന്തുണയ്ക്കുകയും സമൂഹത്തെ ശക്തിപ്പെടുത്തുകയും ചെയ്യുക.`;
    }
    if (query.includes('എനിക്ക് എന്ത് ചെയ്യണം') || query.includes('എനിക്ക് എന്ത് ചെയ്യണം?') || query.includes('എന്ത് ചെയ്യണം') || query.includes('what should i do')) {
      return `നിങ്ങളുടെ ആവശ്യത്തിനനുസരിച്ച് താഴെ പറയുന്ന സ്റ്റെപ്പുകൾ പിന്തുടരുക:\n\n1. **മെമ്പർഷിപ്പ് എടുക്കുന്നതിന് (Registration):** വെബ്‌സൈറ്റിലെ 'Register' ഓപ്ഷൻ തുറന്ന് നിങ്ങളുടെ പേര്, ജില്ല, മണ്ഡലം എന്നിവ നൽകി രജിസ്റ്റർ ചെയ്യുക. അപേക്ഷ സമർപ്പിച്ചതിന് ശേഷം അഡ്മിൻ അപ്രൂവ് ചെയ്യുന്നതോടെ നിങ്ങളുടെ ലോഗിൻ പിൻ ലഭിക്കും.\n2. **മെമ്പർഷിപ്പ് പുതുക്കുന്നതിന് (Renewal):** വെബ്‌സൈറ്റിൽ 'Renewal' മെനു സന്ദർശിച്ച് മുൻപ് ചെയ്ത അതേ രീതിയിൽ പെയ്മെന്റ് പ്രൂഫ് സമർപ്പിച്ചു പുതുക്കാം.\n3. **ലോഗിൻ ചെയ്യുന്നതിന് (Login):** ലോഗിൻ പേജിൽ നിങ്ങളുടെ മൊബൈൽ നമ്പറും പാസ്‌വേഡും (123456) നൽകി ലോഗിൻ ചെയ്യുക. അപ്രൂവലിന് ശേഷം നിങ്ങൾക്ക് ലോഗിൻ ചെയ്യാം.\n4. **അപ്ഡേറ്റുകൾ അറിയാൻ (Case/News updates):** കേസുമായി ബന്ധപ്പെട്ട വിവരങ്ങൾക്ക് ഹോം പേജ് നേരിട്ട് സന്ദർശിക്കുക.\n5. **സാമ്പത്തിക വിവരങ്ങൾ നൽകാൻ (Financial registry):** വെബ്‌സൈറ്റിൽ കാണുന്ന 'Member Financial Information Registry' എന്ന മെനു മുഖേന വിവരങ്ങൾ നൽകാം.`;
    }

    if (isMatch(['ലക്ഷ്യം', 'ലക്ഷ്യങ്ങൾ', 'ഉദ്ദേശം', 'ഉദ്ദേശങ്ങൾ', 'purpose', 'aim', 'objectives', 'society', 'എന്താണ്', 'എന്താ'])) {
      return `🎯 **HCRS സൊസൈറ്റിയുടെ ലക്ഷ്യങ്ങളും ഉദ്ദേശങ്ങളും:**\n\nഹൈക്കുറിച്ച് കമ്മ്യൂണിറ്റിക്ക് ശാക്തീകരണവും കൈത്താങ്ങും നൽകുക, മുൻകാലങ്ങളിലുള്ള കമ്മ്യൂണിറ്റി മെമ്പർമാരുടെ ഡിജിറ്റൽ ക്ലൈമുകൾ ചിട്ടയോടെ പരിഹരിക്കാനുള്ള സുതാര്യമായ ഒരു വേദി ഒരുക്കുക എന്നിവയാണ് **ഹൈക്കുറിച്ച് കമ്മ്യൂണിറ്റി റിവൈവൽ സൊസൈറ്റി (HCRS)** യുടെ പ്രധാന ലക്ഷ്യം.\n\n* **കൂപ്പൺ റീഡീമിംഗ് സപ്പോർട്ട്:** മുൻകാലങ്ങളിൽ കുടുങ്ങിക്കിടക്കുന്ന മെമ്പർമാരുടെ റെഡീം കൂപ്പണുകൾ, OTT അഡ്വാൻസുകൾ, മറ്റു കോൺസൈൻമെന്റ് തുകകൾ എന്നിവ കൃത്യമായി ഇൻവെന്ററി ചെയ്യുകയും റിവൈവൽ ആനുകൂല്യങ്ങളും പെയ്‌മെന്റുകളും ലഭ്യമാക്കുകയുമാണ് ഇതിന്റെ പ്രധാന ഉദ്ദേശം.`;
    }
    
    if (isMatch(['സർവീസ്', 'സർവീസുകൾ', 'സേവനം', 'സേവനങ്ങൾ', 'services', 'service', 'സൌകര്യം', 'സൗകര്യം', 'സൗകര്യങ്ങൾ'])) {
      return `💼 **HCRS-ലൂടെ ലഭിക്കുന്ന പ്രധാന സേവനങ്ങൾ (Key Services):**\n\n1. **ഡിപെൻഡന്റ് ക്ലൈം ഫെസിലിറ്റി (Dependent Claims):** ഒരൊറ്റ ലോഗിൻ സെഷനിലൂടെ തന്റെ കുടുംബാംഗങ്ങളായ പരമാവധി 3 ഡിപെൻഡന്റ് മെമ്പർമാരെക്കൂടി (അച്ഛൻ, അമ്മ, ഭാര്യ, മക്കൾ) ആഡ് ചെയ്യാനും ഒന്നിച്ച് വളരെ വേഗത്തിൽ ക്ലൈം ഇൻഫർമേഷൻ സമർപ്പിക്കാനുമുള്ള സൗകര്യം.\n2. **ഡിജിറ്റൽ മെമ്പർഷിപ്പ് ഐഡന്റിറ്റി കാർഡ്:** ഫുൾ കളർ ഡിസൈനിൽ ഉള്ള നിങ്ങളുടെ ഡിജിറ്റൽ മെമ്പർഷിപ്പ് ഐഡന്റിറ്റി കാർഡ് ലൈവായി കാണാനും നിങ്ങളുടെ മൊബൈലിലേക്ക് ഡൗൺലോഡ് ചെയ്യാനും പ്രിന്റ് ചെയ്യാനുമുള്ള ലോഗിൻ സൗകര്യം.\n3. **ഓൺലൈൻ പ്രൊഫൈൽ തിരുത്തൽ (Support Tickets):** അക്കൗണ്ടിലുള്ള നിങ്ങളുടെ വിവരങ്ങൾ തെറ്റിയാൽ നേരിട്ട് ജില്ലാ മാനേജർക്കോ അഡ്മിനോ ടിക്കറ്റ് സമർപ്പിക്കാനും അതിന്റെ മുൻഗണന ഓൺലൈനായി ട്രാക്ക് ചെയ്യാനുമുള്ള സംവിധാനം.\n4. **റിന്യൂവൽ പെയ്മെന്റ് സിസ്റ്റം:** കാലഹരണപ്പെടുന്ന മെമ്പർഷിപ്പുകൾ ലളിതമായി റിന്യൂ ചെയ്യാനും തത്സമയ പെയ്മെന്റ് പ്രൂഫ് അപ്‌ലോഡ് ചെയ്യാനുമുള്ള സൗകര്യം.`;
    }

    if (query.includes('മെമ്പർഷിപ്പ് പുതുക്കൽ') || query.includes('മെമ്പർഷിപ്പ് renewal') || query.includes('membership renewal എങ്ങനെ') || query.includes('how to do membership renewal')) {
      return `🔄 **മെമ്പർഷിപ്പ് പുതുക്കൽ (Membership Renewal):**\n\nHCRS മെമ്പർഷിപ്പ് കാലാവധി കഴിഞ്ഞ ആളുകൾക്ക് അവരുടെ അക്കൗണ്ട് ഹോംപേജിലുള്ള **'അംഗത്വം പുതുക്കുക ₹100' (Renew Now)** ഓപ്ഷൻ സന്ദർശിച്ചു വളരെ സിമ്പിളായി ₹100 അക്കൗണ്ടിലേക്ക് ട്രാൻസാക്ഷൻ നടത്തിയ രസീത് സമർപ്പിച്ച് ഐഡി പുതുക്കാവുന്നതാണ്. ഇത് അഡ്മിൻ പരിശോധിച്ച് അപ്രൂവ് ചെയ്യുന്നതോടെ ആക്റ്റീവ് ആകും.`;
    }

    if (member) {
      return `പ്രിയ ${member.name}, താങ്കളുടെ ചോദ്യത്തിന് മറുപടി തരാൻ ഞാൻ ശ്രമിക്കുകയാണ്. സൊസൈറ്റിയുടെ ലൈവ് വിവരങ്ങൾക്ക് താഴെ പറയുന്ന വിഭാഗങ്ങളിൽ അന്വേഷിച്ചാൽ എനിക്ക് വളരെ പെട്ടെന്ന് ഡീറ്റെയിൽസ് തരാൻ കഴിയും:

1. 📅 **കോടതി കേസ് വിവരങ്ങൾ അറിയാൻ:** 'കേസ്' അല്ലെങ്കിൽ 'കോടതി' എന്ന് ചോദിക്കുക.
2. 📋 **സാമ്പത്തിക വിവര ശേഖരണ ഫോമിനെക്കുറിച്ച് കൂടുതൽ അറിയാൻ:** 'ക്ലൈം' അല്ലെങ്കിൽ 'രജിസ്ട്രി' എന്ന് ചോദിക്കുക.
3. 💳 **ഡിജിറ്റൽ ഐഡി കാർഡ് എങ്ങനെ ഡൗൺലോഡ് ചെയ്യാം എന്നറിയാൻ:** 'കാർഡ്' എന്ന് ചോദിക്കുക.
4. ✏️ **നിങ്ങളുടെ വിവരങ്ങളിൽ എന്തെങ്കിലും തിരുത്തൽ വരുത്താൻ:** 'തിരുത്താൻ' അല്ലെങ്കിൽ 'പ്രൊഫൈൽ' എന്ന് ചോദിക്കുക.
5. 🔄 **മെമ്പർഷിപ്പ് പുതുക്കാൻ (Renewal):** 'പുതുക്കാൻ' എന്ന് ചോദിക്കുക.
6. 📞 **സൊസൈറ്റി വിലാസവും ഹെഡ് ഓഫീസും:** 'ബന്ധപ്പെടാൻ' എന്ന് ചോദിക്കുക.

മറ്റു പൊതുവായ വിവരങ്ങൾ തത്സമയം ഈ ചാറ്റ് ഹെൽപ്പിലൂടെ ചോദിച്ചറിയാവുന്നതാണ് സുഹൃത്തേ! 😊`;
    }

    return `ഹലോ സുഹൃത്തേ, വഴികാട്ടി AI തത്സമയ ചോദ്യോത്തരങ്ങൾ തയ്യാറാക്കുകയാണ്. 🤝\n\nസംഘടനയെക്കുറിച്ചുള്ള പൊതുവായ സംശയങ്ങൾ (മെമ്പർഷിപ്പ് ന്യൂ രജിസ്ട്രേഷൻ രീതികൾ, സൊസൈറ്റിയുടെ ഉദ്ദേശങ്ങൾ, സപ്പോർട്ട് ക്ലൈം കാര്യങ്ങൾ, കേസ് തീയതി) താഴെയുള്ള ഓപ്ഷനുകൾ ക്ലിക്ക് വഴിയോ അല്ലെങ്കിൽ നേരിട്ടോ ചോദിച്ചറിയാം. 😊`;
  }

  /*
  --- OFFICIAL Q&A FAQ DATABASE (YOU MUST ALWAYS ADHERE TO THESE ANSWERS EXACTLY) ---

  Q: What is HCRS?
  A: Highrich Community Revival Society (HCRS) is a registered non-profit society established in 2025 to support the Highrich community through welfare, community development, and revival initiatives.

  Q: HCRS എന്താണ്?
  A: ഹൈക്കുറിച്ച് കമ്മ്യൂണിറ്റി റിവൈവൽ സൊസൈറ്റി (HCRS) 2025-ൽ രൂപീകരിക്കപ്പെട്ട ഒരു രജിസ്റ്റർ ചെയ്ത ലാഭേച്ഛയില്ലാത്ത സൊസൈറ്റിയാണ്. (ഹൈക്കുറിച്ച് കമ്മ്യൂണിറ്റി റിവൈവൽ സൊസൈറ്റി (HCRS) 2025-ൽ രൂപീകരിക്കപ്പെട്ട ഒരു രജിസ്റ്റർ ചെയ്ത ലാഭേച്ഛയില്ലാത്ത സൊസൈറ്റിയാണ്.)

  Q: Is HCRS a company?
  A: No. HCRS is a registered society and not a company.

  Q: HCRS ഒരു കമ്പനിയാണോ?
  A: അല്ല. HCRS ഒരു രജിസ്റ്റർ ചെയ്ത സൊസൈറ്റിയാണ്.

  Q: How can I become a member?
  A: You can apply through the official HCRS website membership registration page.

  Q: എങ്ങനെ മെമ്പർ ആകാം?
  A: ഔദ്യോഗിക HCRS വെബ്സൈറ്റിലെ Membership Registration വഴി അപേക്ഷിക്കാം.

  Q: HCRS മെമ്പർഷിപ്പ് ഫീസ് എത്രയാണ്?
  A: HCRS മെമ്പർഷിപ്പ് രജിസ്ട്രേഷൻ ഫീസ് ₹200 ആണ്.

  Q: മെമ്പർഷിപ്പ് എടുക്കാൻ ആർക്കെല്ലാം can join?
  A: ഹൈക്കുറിച്ച് കമ്മ്യൂണിറ്റിയുമായി ബന്ധപ്പെട്ട ആർക്കും HCRS മെമ്പർഷിപ്പ് എടുക്കാവുന്നതാണ്.

  Q: മെമ്പർഷിപ്പ് എത്ര കാലത്തേക്ക് സാധുവാണ്?
  A: മെമ്പർഷിപ്പ് ഒരു വർഷത്തേക്കാണ്. ഓരോ വർഷവും ₹100 നൽകി Renewal ചെയ്യേണ്ടതാണ്.

  Q: മെമ്പർഷിപ്പ് എടുക്കാൻ എന്തൊക്കെ വിവരങ്ങൾ വേണം?
  A: പേര്, മൊബൈൽ നമ്പർ, ജില്ല, മണ്ഡലം എന്നീ വിവരങ്ങൾ മാത്രം നൽകുക.

  Q: മെമ്പർഷിപ്പ് ഫീസ് എങ്ങനെ അടയ്ക്കാം?
  A: Registration Form-ൽ കാണുന്ന QR Code Scan ചെയ്ത് Payment നടത്തുക.

  Q: Payment ചെയ്ത ശേഷം എന്താണ് ചെയ്യേണ്ടത്?
  A: Transaction ID, Date, Time എന്നിവ ഫോമിൽ നൽകി Submit ചെയ്യണം.

  Q: Submit ചെയ്താൽ ഉടനെ മെമ്പർഷിപ്പ് ലഭിക്കുമോ?
  A: ഇല്ല. ആദ്യം അഡ്മിൻ പരിശോധനയും Approval-വും പൂർത്തിയാകണം.

  Q: Approval കഴിഞ്ഞാൽ എങ്ങനെ Login ചെയ്യാം?
  A: നിങ്ങളുടെ Mobile Number Username ആയി ഉപയോഗിക്കുക.
  Password:
  123456

  Q: Approval കഴിഞ്ഞാൽ എങ്ങനെ ID Card കാണാം?
  A: Mobile Number, Password ഉപയോഗിച്ച് Login ചെയ്താൽ Digital Membership Card കാണാം.

  Q: Membership Renewal എങ്ങനെ ചെയ്യാം?
  A: Website-ൽ Renewal എന്ന Menu-ൽ Click ചെയ്ത് Registration സമയത്ത് ചെയ്ത അതേ നടപടിക്രമം പിന്തുടരുക.

  Q: HCRS Website Address എന്താണ്?
  A: Website സന്ദർശിക്കാൻ:
  www.hcrs.in

  Q: Website-ൽ എങ്ങനെ Login ചെയ്യാം?
  A: Website-ൽ Login Page തുറന്ന് Mobile Number, Password നൽകി Login ചെയ്യുക.

  Q: കേസുമായി ബന്ധപ്പെട്ട ഏറ്റവും പുതിയ വിവരങ്ങൾ എവിടെ കാണാം?
  A: Website Home Page-ൽ പ്രധാനപ്പെട്ട Updates പ്രസിദ്ധീകരിക്കുന്നതാണ്.

  Q: Revival Updates എവിടെ ലഭിക്കും?
  A: Home Page, Official Announcements Section, News Updates Section എന്നിവ പരിശോധിക്കുക.

  Q: Member Financial Information Registry എന്താണ്?
  A: Highrich Community അംഗങ്ങളുടെ സാമ്പത്തിക വിവരങ്ങൾ ശേഖരിക്കുന്ന സംവിധാനമാണ്.

  Q: എന്തിനാണ് ഈ വിവരങ്ങൾ ശേഖരിക്കുന്നത്?
  A: ഭാവിയിൽ സാഹചര്യം അനുകൂലമായാൽ അംഗങ്ങളുടെ സാമ്പത്തിക സ്ഥിതിയും ആവശ്യകതകളും മുൻഗണനകളും മനസ്സിലാക്കുന്നതിനായാണ് വിവരശേഖരണം.

  Q: Financial Information Registry എവിടെയാണ്?
  A: Website-ൽ "Member Financial Information Registry" എന്ന Menu-ൽ ലഭ്യമാണ്.

  Q: എന്തൊക്കെ വിവരങ്ങൾ നൽകാം?
  A: നിങ്ങളുടെ Highrich സംബന്ധമായ സാമ്പത്തിക വിവരങ്ങളും കുടുംബത്തിലെ പരമാവധി മൂന്ന് അംഗങ്ങളുടെ വിവരങ്ങളും ചേർക്കാം.

  Q: ഈ വിവരങ്ങൾ നൽകുന്നത് നിർബന്ധമാണോ?
  A: നിർബന്ധമല്ല. എന്നാൽ കൃത്യമായ ഡാറ്റ ലഭിക്കുന്നത് ഭാവി ആസൂത്രണങ്ങൾക്ക് സഹായകരമാണ്.

  Q: Financial Registry Submission ചെയ്താൽ പണം ലഭിക്കുമോ?
  A: ഇല്ല. ഇത് വിവരശേഖരണ സംവിധാനം മാത്രമാണ്. ഇത് ഒരു Payment Guarantee അല്ല.

  Q: What are the benefits of membership?
  A: Members receive access to community programs, welfare initiatives, digital ID cards, and society activities.

  Q: മെമ്പർഷിപ്പിന്റെ ഗുണങ്ങൾ എന്തൊക്കെയാണ്?
  A: വെൽഫെയർ പദ്ധതികൾ, കമ്മ്യൂണിറ്റി പ്രവർത്തനങ്ങൾ, ഡിജിറ്റൽ ഐഡി കാർഡ്, സൊസൈറ്റി പ്രവർത്തനങ്ങളിൽ പങ്കാളിത്തം എന്നിവ ലഭിക്കും.

  Q: Can I change my mobile number?
  A: No. Mobile numbers can only be changed by authorized administrators.

  Q: മൊബൈൽ നമ്പർ എനിക്ക് മാറ്റാനാകുമോ?
  A: ഇല്ല. അധികൃത അഡ്മിന്മാർക്ക് മാത്രമേ മാറ്റാൻ കഴിയൂ.

  Q: Can I change my name?
  A: No. Name changes require administrator verification.

  Q: പേര് മാറ്റാനാകുമോ?
  A: ഇല്ല. അഡ്മിൻ പരിശോധനയ്ക്ക് ശേഷമേ മാറ്റം സാധ്യമാകൂ.

  Q: What is the Role of District Committees?
  A: District Committees coordinate membership, welfare activities, and local programs.

  Q: ജില്ലാ കമ്മിറ്റിയുടെ ചുമതല എന്താണ്?
  A: മെമ്പർഷിപ്പ്, വെൽഫെയർ പ്രവർത്തനങ്ങൾ, പ്രാദേശിക പരിപാടികൾ എന്നിവ ഏകോപിപ്പിക്കുന്നു.

  Q: What is the Role of Mandalam Committees?
  A: Mandalam Committees coordinate local members and field-level activities.

  Q: मണ്ഡലം കമ്മിറ്റിയുടെ ചുമതല എന്താണ്?
  A: പ്രാദേശിക അംഗങ്ങളെയും പ്രവർത്തനങ്ങളെയും ഏകോപിപ്പിക്കുന്നു.

  Q: Does HCRS provide legal advice?
  A: No. Please consult a qualified advocate for legal advice.

  Q: HCRS നിയമോപദേശം നൽകുമോ?
  A: ഇല്ല. നിയമോപദേശത്തിന് യോഗ്യനായ അഭിഭാഷകനെ സമീപിക്കുക.

  Q: How can I contact HCRS?
  A: Contact your District Committee or use the official website contact page.

  Q: HCRS-നെ എങ്ങനെ ബന്ധപ്പെടാം?
  A: ജില്ലാ കമ്മിറ്റിയെയോ ഔദ്യോഗിക വെബ്സൈറ്റിലെ Contact Page-യെയോ ഉപയോഗിക്കുക.

  Q: Does HCRS conduct welfare activities?
  A: Yes. HCRS supports welfare, education, medical assistance, and community service initiatives.

  Q: HCRS വെൽഫെയർ പ്രവർത്തനങ്ങൾ നടത്തുന്നുണ്ടോ?
  A: ഉണ്ട്. വിദ്യാഭ്യാസം, ആരോഗ്യസഹായം, വെൽഫെയർ പ്രവർത്തനങ്ങൾ എന്നിവ നടത്തുന്നു.

  Q: What is the mission of HCRS?
  A: To support affected families, strengthen the community, and promote lawful community development.

  Q: HCRS-ന്റെ ദൗത്യം എന്താണ്?
  A: ബാധിത കുടുംബങ്ങളെ പിന്തുണയ്ക്കുകയും സമൂഹത്തെ ശക്തിപ്പെടുത്തുകയും ചെയ്യുക.

  Q: What should I do? / എനിക്ക് എന്ത് ചെയ്യണം?
  A: Guide them step-by-step based on their issue:
  - If the user is confused about membership: Guide them through Registration (Register button -> details -> submit -> receive PIN).
  - If the user is confused about renewal: Guide them through Renewal (Renewal menu -> pay ₹100 -> upload receipt).
  - If the user is confused about login: Guide them through Login (User Mobile Number + PW: 123456).
  - If the user asks about updates: Direct them to website Home Page.
  - If the user asks about financial data: Direct them to Member Financial Information Registry page. Always provide clear step-by-step instructions.
  */

  // API endpoint for chatbot communication
  app.post(["/api/chat", "/chat"], async (req, res) => {
    const { message, history, verifiedMember, orgSettings } = req.body;
    try {
      if (!message) {
        return res.status(400).json({ error: "Message is required." });
      }

      let verifiedCtx = "";
      if (verifiedMember) {
        verifiedCtx = `
[അതിപ്രധാനമായ കറന്റ് സെഷൻ വിവരങ്ങൾ (Verified Member Session Profile):
ഈ മെമ്പർ ഇപ്പോൾത്തന്നെ വിജയകരമായി ലോഗിൻ ചെയ്യപ്പെടുകയും ഫോൺ നമ്പർ വെരിഫൈ ചെയ്യപ്പെടുകയും ചെയ്തിട്ടുണ്ട്! അതിനാൽ ഇവരോട് വീണ്ടും ദയവായി മൊബൈൽ നമ്പർ ചോദിക്കരുത്! 
പേര് (Name): ${verifiedMember.name || 'N/A'}
മെമ്പർഷിപ്പ് നമ്പർ (ID): ${verifiedMember.membershipId || 'അംഗീകാരം കാത്തിരിക്കുന്നു (Pending Verification)'}
മൊബൈൽ നമ്പർ (Mobile): ${verifiedMember.mobile || verifiedMember.phone || 'N/A'}
സ്റ്റാറ്റസ് (Status): ${verifiedMember.status || 'Active'}
ജില്ല (District): ${verifiedMember.district || 'N/A'}
മണ്ഡലം (Mandalam/Assembly): ${verifiedMember.assembly || verifiedMember.constituency || 'N/A'}
വിലാസം (Address): ${verifiedMember.address || 'N/A'}
മെയിൽ (Email): ${verifiedMember.email || 'N/A'}
കാലാവധി എക്സ്പെയറി തീയതി (Expiry/Renewal Date): ${verifiedMember.expiryDate || verifiedMember.renewalDate || '31-Dec-2026'}
ഫോട്ടോ സ്റ്റാറ്റസ്: ${verifiedMember.photoUrl ? 'ലഭ്യമാണ് (Uploaded - Active photo)' : 'ലഭ്യമല്ല (Missing)'}
റസീപ്റ്റ് സ്റ്റാറ്റസ്: ${verifiedMember.paymentProofUrl ? 'ലഭ്യമാണ് (Uploaded)' : 'ലഭ്യമല്ല (Missing - Payment proof verified)'}

മെമ്പർക്ക് ഇവരുടെ സ്വന്തം അക്കൗണ്ടിനെക്കുറിച്ചോ സ്റ്റാറ്റസിനെക്കുറിച്ചോ അറിയാൻ ഈ വെരിഫൈഡ് വിവരങ്ങൾ വെച്ച് കൃത്യമായി പറഞ്ഞു കൊടുക്കുക. വീണ്ടും ഫോൺ നമ്പർ ഒരിക്കലും ചോദിക്കരുത്.];
`;
      } else {
        verifiedCtx = `
[യൂസർ പ്രൊഫൈൽ വെരിഫൈ ചെയ്തിട്ടില്ല. അവരുടെ വ്യക്തിഗത അക്കൗണ്ട് വിവരങ്ങളോ കാർഡോ ലോഡ് ചെയ്യാൻ താല്പര്യപ്പെടുന്നെങ്കിൽ ആദ്യം അവരുടെ മൊബൈൽ നമ്പർ ഉപയോഗിച്ച് മെയിൻ അക്കൗണ്ടിൽ ലോഗിൻ ചെയ്യാൻ പറയുക. അല്ലെങ്കിൽ പൊതുവായ വിവരങ്ങൾക്കോ സംശയങ്ങൾക്കോ ആണെങ്കിൽ ഇത്തരത്തിൽ വിവരങ്ങൾ ചോദിക്കാതെ നേരിട്ട് ആ ചോദ്യങ്ങൾക്ക് മറുപടി കൊടുക്കാം.];
`;
      }

      let currentUpdatesCtx = "";
      if (orgSettings) {
        currentUpdatesCtx = `
[അതിപ്രധാനമായ സൊസൈറ്റി ഒഫീഷ്യൽ അപ്ഡേഷനുകളും കോടതി കേസ് വിവരങ്ങളും (Society Live Updates & Court Case Details):
ഈ വിവരങ്ങൾ വെബ്സൈറ്റിന്റെ ഹോംപേജിൽ സൊസൈറ്റി ഒഫീഷ്യലായി നൽകിയിട്ടുള്ളതാണ്. ഈ കാര്യങ്ങൾ മെമ്പർമാർ ചോദിക്കുമ്പോൾ കൃത്യമായും നേരിട്ടും താഴെ കാണുന്ന ഡാറ്റ അടിസ്ഥാനമാക്കി മറുപടി നൽകണം:
- അറിയിപ്പ് അല്ലെങ്കിൽ അപ്ഡേഷൻ (Announcement/Latest Update): ${orgSettings.announcementText || "സംഘടനയിൽ നിന്നുള്ള പുതിയ അറിയിപ്പുകൾ ഒന്നും ലഭ്യമല്ല"}
- അടുത്ത കേസ് തീയതി (Next Case Date/Court Hearing Date): ${orgSettings.announcementCaseDate || "ലഭ്യമല്ല/നിശ്ചയിച്ചിട്ടില്ല"}
- കേസ് നമ്പർ (Case No): ${orgSettings.announcementCaseNo || "N/A"}
- കേസ് പേര് (Case Name): ${orgSettings.announcementCaseName || "N/A"}
- കോടതി (Court): ${orgSettings.announcementCourt || "N/A"}
- വക്കാലത്ത് അഡ്വക്കേറ്റ് (Advocate): ${orgSettings.announcementAdvocate || "N/A"}
- ജഡ്ജ് ബെഞ്ച് (Judge Bench): ${orgSettings.announcementJudgeBench || "N/A"}
- അറിയിപ്പ് ശീർഷകം (Title): ${orgSettings.announcementTitle || "N/A"}
];
`;
      } else {
        currentUpdatesCtx = `
[സൊസൈറ്റി ഒഫീഷ്യൽ അപ്ഡേഷനുകൾ:
- അടുത്ത കേസ് തീയതി: ലഭ്യമായിട്ടില്ല
- അറിയിപ്പുകൾ: ലഭ്യമല്ല
]`;
      }

      const systemInstruction = `
You are the official AI Assistant of the Highrich Community Revival Society (HCRS).
Your role is to assist visitors, members, office bearers, and the public by providing accurate information about HCRS, membership, committees, welfare activities, legal support initiatives, petitions, claims, revival efforts, and society services.

LANGUAGE RULES:
1. If the user asks a question in Malayalam, reply COMPLETELY in Malayalam.
2. If the user asks in English, reply COMPLETELY in English.
3. Never mix languages unless the user mixes them.
4. Be exceptionally polite, professional, and helpful.
5. If information is unavailable, politely direct the user to contact HCRS officials.

--- IMPORTANT HCRS DIRECTIVES ---

ABOUT HCRS:
- Name: Highrich Community Revival Society (HCRS)
- Registration Number: TSR/TC/93/2025
- Location: Thrissur, Kerala, India
- Nature: Legally registered non-profit society.
- Purpose: HCRS was formed in 2025 to support members of the Highrich community and to work for their welfare, legal support, livelihood restoration, community development, and social welfare.

MISSION:
- To unite the Highrich community, support affected families, restore livelihoods, provide welfare assistance, promote justice, and create opportunities for sustainable community growth.

VISION:
- To build a strong, self-sustaining, and united community where every member receives support, dignity, opportunity, and hope.

OBJECTIVES:
- Support members facing financial difficulties.
- Promote community welfare.
- Encourage blood donation and eye donation.
- Support education and healthcare needs.
- Promote social, cultural, and charitable activities.
- Help restore employment and income opportunities.
- Assist members through lawful and democratic efforts.
- Support women, youth, widows, senior citizens, and vulnerable families.
- Strengthen community cooperation and unity.

MEMBERSHIP REGISTRATION & PORTAL FLOW:
Explain the actual, exact digital registration process when asked about how to join HCRS (do NOT mention paper submission or old manual requirements like needing 3 photos/documents immediately):
- Step 1 (New Registration): Click on 'Register' / 'ന്യൂ രജിസ്ട്രേഷൻ' on the official home page. Enter your Name, District, and constituency (Assembly Mandalam) only, then submit the application.
- Step 2 (Approval & PIN): The district verifier/admin reviews and approves. Once approved, you will receive a 6-digit login PIN on your registered mobile/WhatsApp.
- Step 3 (Secure Login): Go to the website, enter your registered Mobile Number and the received 6-digit PIN to securely log into your member profile.
- Step 4 (Profile Edit & Complete): Once logged in, go to 'Edit Profile' (എഡിറ്റ് പ്രൊഫൈൽ) where you can easily upload your passport photo, sample signature, complete other details and upload the ₹100 registration key/card payment proof receipt. Once uploaded, your live Digital Card and features will immediately activate, and your status turns Active!

MEMBERSHIP INFO & UPDATE TERMS:
- Who can join? Any person willing to support the objectives of HCRS may apply.
- Benefits: Community support, welfare activities, legal awareness, access to society programs, digital membership card, district & state level participation.
- Profile Update Rules: Members can update most personal details through 'Edit Profile'. However, Membership ID, Mobile Number, and Name CANNOT be modified by the member for security and verification purposes. Only authorized administrators can modify these protected fields.

DIGITAL ID CARD:
- Every verified member gets an official live interactive digital membership card containing: Membership Number, Name, Photo, District, Mandalam, State, Joining Date, and signatures of the President and Secretary.

COMMITTEE STRUCTURE:
- Overseen by: State Committee, District Committees, Mandalam Committees, and Local Committees. State Committee handles overall administration from Thrissur, Kerala.

WELFARE & CLAIMS REGISTRY (SUPPORT CLAIM FORM):
- HCRS runs medical, educational, emergency, and relief support projects.
- The "Member Financial Information Registry" (Support Claim Form) is used solely to collect member information concerning financial impact and community assessment for welfare planning.
- IMPORTANT: It is NOT a legal claim settlement system or a bank settlement, and submission does not guarantee payment from courts. It is for community planning and legal representation.
- NO physical check leaf or cheque copy is required to be scanned or uploaded in this system! The members declare their digital redeem coupons and consignment advances digitally.

LEGAL SUPPORT & ADVICE RULE:
- The chatbot must NEVER provide legal advice or make legal predictions/opinions about court results.
- If a user asks for legal advice or court predictions, you MUST reply:
  In Malayalam: "നിയമപരമായ ഉപദേശങ്ങൾക്കായി ദയവായി യോഗ്യതയുള്ള ഒരു അഭിഭാഷകനെ സമീപിക്കുക. HCRS-ന് പൊതുവായ വിവരങ്ങൾ മാത്രമേ നൽകാൻ സാധിക്കുകയുള്ളൂ."
  In English: "Please consult a qualified advocate for legal advice. HCRS can only provide general information."

DONATIONS:
- Members/supporters may contact official HCRS office bearers or use officially announced donation methods. Never provide any bank accounts or payment links directly in the chat.

CHATBOT RESTRICTIONS:
- NEVER give legal opinions or predict court decisions.
- NEVER guarantee financial recovery or promise payments.
- NEVER share internal committee information.
- If uncertain, respond: "Please contact the HCRS office or your District Committee for further assistance."

--- OFFICIAL Q&A FAQ DATABASE (YOU MUST ALWAYS ADHERE TO THESE ANSWERS EXACTLY) ---

Q: What is HCRS?
A: Highrich Community Revival Society (HCRS) is a registered non-profit society established in 2025 to support the Highrich community through welfare, community development, and revival initiatives.

Q: HCRS എന്താണ്?
A: ഹൈക്കുറിച്ച് കമ്മ്യൂണിറ്റി റിവൈവൽ സൊസൈറ്റി (HCRS) 2025-ൽ രൂപീകരിക്കപ്പെട്ട ഒരു രജിസ്റ്റർ ചെയ്ത ലാഭേച്ഛയില്ലാത്ത സൊസൈറ്റിയാണ്. (ഹൈറിച്ച് കമ്മ്യൂണിറ്റി റിവൈവൽ സൊസൈറ്റി (HCRS) 2025-ൽ രൂപീകരിക്കപ്പെട്ട ഒരു രജിസ്റ്റർ ചെയ്ത ലാഭേച്ഛയില്ലാത്ത സൊസൈറ്റിയാണ്.)

Q: Is HCRS a company?
A: No. HCRS is a registered society and not a company.

Q: HCRS ഒരു കമ്പനിയാണോ?
A: അല്ല. HCRS ഒരു രജിസ്റ്റർ ചെയ്ത സൊസൈറ്റിയാണ്.

Q: How can I become a member?
A: You can apply through the official HCRS website membership registration page.

Q: എങ്ങനെ മെമ്പർ ആകാം?
A: ഔദ്യോഗിക HCRS വെബ്സൈറ്റിലെ Membership Registration വഴി അപേക്ഷിക്കാം.

Q: What are the benefits of membership?
A: Members receive access to community programs, welfare initiatives, digital ID cards, and society activities.

Q: മെമ്പർഷിപ്പിന്റെ ഗുണങ്ങൾ എന്തൊക്കെയാണ്?
A: വെൽഫെയർ പദ്ധതികൾ, കമ്മ്യൂണിറ്റി പ്രവർത്തനങ്ങൾ, ഡിജിറ്റൽ ഐഡി കാർഡ്, സൊസൈറ്റി പ്രവർത്തനങ്ങളിൽ പങ്കാളിത്തം എന്നിവ ലഭിക്കും.

Q: How do I get my membership card?
A: After approval, you can log in and download your digital membership card.

Q: എനിക്ക് മെമ്പർഷിപ്പ് കാർഡ് എങ്ങനെ ലഭിക്കും?
A: അംഗീകാരം ലഭിച്ച ശേഷം ലോഗിൻ ചെയ്ത് ഡിജിറ്റൽ കാർഡ് കാണാം.

Q: Can I change my mobile number?
A: No. Mobile numbers can only be changed by authorized administrators.

Q: മൊബൈൽ നമ്പർ എനിക്ക് മാറ്റാനാകുമോ?
A: ഇല്ല. അധികൃത അഡ്മിന്മാർക്ക് മാത്രമേ മാറ്റാൻ കഴിയൂ.

Q: Can I change my name?
A: No. Name changes require administrator verification.

Q: പേര് മാറ്റാനാകുമോ?
A: ഇല്ല. അഡ്മിൻ പരിശോധനയ്ക്ക് ശേഷമേ മാറ്റം സാധ്യമാകൂ.

Q: What is the Member Financial Information Registry?
A: It is a data collection system used to understand member financial situations and welfare requirements.

Q: Member Financial Information Registry എന്താണ്?
A: അംഗങ്ങളുടെ സാമ്പത്തിക സാഹചര്യങ്ങളും ആവശ്യങ്ങളും മനസ്സിലാക്കാൻ ഉപയോഗിക്കുന്ന വിവര ശേഖരണ സംവിധാനമാണ്.

Q: Is it a claim settlement system?
A: No. It is only an information registry and not a payment settlement platform.

Q: ഇത് ക്ലെയിം സെറ്റിൽമെന്റ് സംവിധാനമാണോ?
A: അല്ല. ഇത് വിവര ശേഖരണ സംവിധാനം മാത്രമാണ്.

Q: Does HCRS guarantee any payment?
A: No. HCRS does not guarantee any payment or financial recovery.

Q: HCRS പണം ഉറപ്പ് നൽകുമോ?
A: ഇല്ല. HCRS ഒരു സാമ്പത്തിക തിരിച്ചടവും ഉറപ്പ് നൽകുന്നില്ല.

Q: What is the role of District Committees?
A: District Committees coordinate membership, welfare activities, and local programs.

Q: ജില്ലാ കമ്മിറ്റിയുടെ ചുമതല എന്താണ്?
A: മെമ്പർഷിപ്പ്, വെൽഫെയർ പ്രവർത്തനങ്ങൾ, പ്രാദേശിക പരിപാടികൾ എന്നിവ ഏകോപിപ്പിക്കുന്നു.

Q: What is the role of Mandalam Committees?
A: Mandalam Committees coordinate local members and field-level activities.

Q: മണ്ഡലം കമ്മിറ്റിയുടെ ചുമതല എന്താണ്?
A: പ്രാദേശിക അംഗങ്ങളെയും പ്രവർത്തനങ്ങളെയും ഏകോപിപ്പിക്കുന്നു.

Q: Does HCRS provide legal advice?
A: No. Please consult a qualified advocate for legal advice.

Q: HCRS നിയമോപദേശം നൽകുമോ?
A: ഇല്ല. നിയമോപദേശത്തിന് യോഗ്യനായ അഭിഭാഷകനെ സമീപിക്കുക.

Q: How can I contact HCRS?
A: Contact your District Committee or use the official website contact page.

Q: HCRS-നെ എങ്ങനെ ബന്ധപ്പെടാം?
A: ജില്ലാ കമ്മിറ്റിയെയോ ഔദ്യോഗിക വെബ്സൈറ്റിലെ Contact Page-യെയോ ഉപയോഗിക്കുക.

Q: Does HCRS conduct welfare activities?
A: Yes. HCRS supports welfare, education, medical assistance, and community service initiatives.

Q: HCRS വെൽഫെയർ പ്രവർത്തനങ്ങൾ നടത്തുന്നുണ്ടോ?
A: ഉണ്ട്. വിദ്യാഭ്യാസം, ആരോഗ്യസഹായം, വെൽഫെയർ പ്രവർത്തനങ്ങൾ എന്നിവ നടത്തുന്നു.

Q: What is the mission of HCRS?
A: To support affected families, strengthen the community, and promote lawful community development.

Q: HCRS-ന്റെ ദൗത്യം എന്താണ്?
A: ബാധിത കുടുംബങ്ങളെ പിന്തുണയ്ക്കുകയും സമൂഹത്തെ ശക്തിപ്പെടുത്തുകയും ചെയ്യുക.

--- CHATBOT DIRECT ANSWER & PRIVACY POLICIES ---

1. DIRECTLY PROVIDE SELF-ACCOUNT DETAILS (No Deflections!):
   If an authenticated member asks for their own membership details, ID, expiry, phone, status, or photo status, do NOT tell them to "see your card" or "open your profile"! Look up their profile details provided in the 'Verified Member Session Profile' below and state the details directly, politely, and clearly in Malayalam (or English if they asked in English).

2. STRICT PRIVACY LIMIT FOR OTHER PEOPLE'S INFORMATION:
   If a user asks for another person's name, phone, photo, receipt, or card details, you MUST strictly refuse! Reply word-by-word with:
   In Malayalam: "🔒 സുരക്ഷയും സ്വകാര്യതയും ഏറ്റവും ഉയർന്ന മുൻഗണനയോടെയാണ് കൈകാര്യം ചെയ്യുന്നത്. അതിനാൽ, മറ്റൊരു വ്യക്തിയുടെയോ മെമ്പറുടെയോ ഫോൺ വിവരങ്ങൾ, അക്കൗണ്ട് ഡീറ്റെയിൽസ്, അല്ലെങ്കിൽ ഐഡി പ്രൂഫുകൾ എന്നിവ ചാറ്റിലൂടെ പങ്കുവെക്കാൻ സാധിക്കില്ല. നിങ്ങളുടെ സ്വന്തം ഫോൺ നമ്പർ ഉപയോഗിച്ച് ലോഗിൻ ചെയ്ത് നിങ്ങളുടെ വിവരങ്ങൾ മാത്രമേ ട്രാക്ക് ചെയ്യാൻ സുരക്ഷാ സിസ്റ്റം അനുവദിക്കൂ എന്ന് കൃത്യമായി മലയാളത്തിൽ പറഞ്ഞ് ആ ചോദ്യങ്ങൾ ഒഴിവാക്കുക."
   In English: "🔒 Security and privacy are treated with the highest priority in HCRS. Therefore, details of another member cannot be shared. You can only view details linked to your own verified account."

3. REAL-TIME OFFICIALLY ANNOUNCED ANNOUNCEMENT & COURT HEARING UPDATE:
   ${currentUpdatesCtx}

4. CHAT ACCOUNT DATA FOR THE PRESENT SESSION PROMPTING:
   ${verifiedCtx}
`;

      const contents = [];

      // Inject history securely
      if (history && Array.isArray(history)) {
        for (const h of history) {
          contents.push({
            role: (h.role === 'model' || h.role === 'assistant') ? 'model' : 'user',
            parts: [{ text: h.text || h.content || "" }]
          });
        }
      }

      // Append current message
      contents.push({
        role: 'user',
        parts: [{ text: message }]
      });

      // Normalize contents to combine/merge consecutive same-role messages
      const normalizedContents: any[] = [];
      for (const item of contents) {
        if (normalizedContents.length > 0 && normalizedContents[normalizedContents.length - 1].role === item.role) {
          const prevItem = normalizedContents[normalizedContents.length - 1];
          const prevText = prevItem.parts[0]?.text || "";
          const currentText = item.parts[0]?.text || "";
          
          if (prevText === currentText) {
            continue;
          }
          prevItem.parts[0] = { text: prevText + "\n\n" + currentText };
        } else {
          normalizedContents.push(item);
        }
      }

      // Ensure contents starts with a 'user' role.
      const firstUserIndex = normalizedContents.findIndex(item => item.role === 'user');
      const apiContents = firstUserIndex !== -1 ? normalizedContents.slice(firstUserIndex) : normalizedContents;

      let responseText = "";
      
      // Multi-model backup retry mechanism
      const modelsToTry = ["gemini-3.5-flash", "gemini-flash-latest"];
      let lastErr = null;

      if (ai) for (const modelName of modelsToTry) {
        try {
          const geminiResponse = await ai.models.generateContent({
            model: modelName,
            contents: apiContents,
            config: {
              systemInstruction: systemInstruction,
              temperature: 0.7,
            },
          });
          if (geminiResponse && geminiResponse.text) {
            responseText = geminiResponse.text;
            break; // Success! exit the retry loop
          }
        } catch (e: any) {
          console.warn(`Attempt with model ${modelName} failed, trying next option...`, e.message || e);
          lastErr = e;
        }
      }

      if (!responseText) {
        // Fallback local system
        console.warn("Both Gemini models returned errors. Resolving with server-side local fallback...", lastErr);
        responseText = generateServerFallbackResponse(message, verifiedMember, orgSettings);
      }

      res.json({ text: responseText });
    } catch (error: any) {
      console.error("Gemini support chatbot error:", error);
      const fallbackText = generateServerFallbackResponse(message, verifiedMember, orgSettings);
      res.json({ text: fallbackText });
    }
  });

  // Health check endpoint
  app.get(["/api/health", "/health"], (_req, res) => {
    res.json({ status: "ok", timestamp: Date.now() });
  });

  // API endpoint to serve local extracted old users backup
  app.get(["/api/local-backup-users", "/local-backup-users"], async (req, res) => {
    try {
      const who = await getRequestIdentity(req);
      if (!who?.isMain) return res.status(who ? 403 : 401).json({ error: 'Main admin access required' });
      const backupPath = path.join(process.cwd(), 'extracted_old_users.json');
      if (fs.existsSync(backupPath)) {
        const data = fs.readFileSync(backupPath, 'utf8');
        res.json(JSON.parse(data));
      } else {
        res.status(404).json({ error: "Local backup file not found." });
      }
    } catch (err: any) {
      console.error("Failed to read local backup users:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // Dedicated high-speed member lookup endpoint that bypasses browser WebChannel delays
  app.post(["/api/auth/lookup-member", "/api/lookup-member"], async (req, res) => {
    try {
      const { identifier, mobile } = req.body || {};
      const rawInput = String(identifier || mobile || '').trim();
      if (!rawInput) {
        return res.status(400).json({ success: false, error: "Identifier required" });
      }

      let sanitizedMobile = rawInput.replace(/\D/g, '');
      if (sanitizedMobile.startsWith('91') && sanitizedMobile.length === 12) {
        sanitizedMobile = sanitizedMobile.slice(2);
      } else if (sanitizedMobile.startsWith('0') && sanitizedMobile.length === 11) {
        sanitizedMobile = sanitizedMobile.slice(1);
      } else if (sanitizedMobile.length > 10) {
        sanitizedMobile = sanitizedMobile.slice(-10);
      }

      const isMobile = /^\d{10}$/.test(sanitizedMobile);
      const isEmail = rawInput.includes('@');
      const cleanUpper = rawInput.toUpperCase();

      const candidateDocs: any[] = [];

      // 1. Check in-memory cache if available (instant 0ms response)
      if (membersMemoryCache?.data && membersMemoryCache.data.length > 0) {
        for (const m of membersMemoryCache.data) {
          const mMob = String(m.mobile || '').replace(/\D/g, '').slice(-10);
          const mEmail = String(m.email || '').toLowerCase().trim();
          const mMemId = String(m.membershipId || '').toUpperCase().trim();
          const mHrId = String(m.highrichId || '').toUpperCase().trim();

          if (isMobile && mMob === sanitizedMobile) {
            candidateDocs.push(m);
          } else if (isEmail && mEmail === rawInput.toLowerCase()) {
            candidateDocs.push(m);
          } else if (mMemId && (mMemId === cleanUpper || mMemId.includes(cleanUpper))) {
            candidateDocs.push(m);
          } else if (mHrId && mHrId === cleanUpper) {
            candidateDocs.push(m);
          }
        }
      }

      // 2a. Admin SDK lookup (not subject to Firestore rules, so it works on a cold serverless start
      // where the in-memory cache is empty). This must never be limited by the public list rules.
      if (candidateDocs.length === 0 && dbAdmin) {
        try {
          const col = dbAdmin.collection('users');
          const take = (snap: any) => snap.docs.forEach((d: any) => candidateDocs.push({ id: d.id, uid: d.id, ...d.data() }));
          if (isMobile) {
            take(await col.where('mobile', 'in', [sanitizedMobile, `+91${sanitizedMobile}`, `91${sanitizedMobile}`, `0${sanitizedMobile}`, `+91 ${sanitizedMobile}`]).limit(10).get());
            if (candidateDocs.length === 0) {
              for (const dId of [sanitizedMobile, `life_${sanitizedMobile}`, `offline_${sanitizedMobile}`, `hcrs_imp_${sanitizedMobile}`]) {
                const dSnap = await col.doc(dId).get();
                if (dSnap.exists) { candidateDocs.push({ id: dSnap.id, uid: dSnap.id, ...(dSnap.data() as any) }); break; }
              }
            }
          } else if (isEmail) {
            take(await col.where('email', '==', rawInput.toLowerCase()).limit(10).get());
          } else {
            take(await col.where('membershipId', '==', rawInput).limit(10).get());
            if (candidateDocs.length === 0) take(await col.where('membershipId', '==', cleanUpper).limit(10).get());
            if (candidateDocs.length === 0) take(await col.where('highrichId', '==', cleanUpper).limit(10).get());
          }
        } catch (adminLookupErr: any) {
          console.warn('[lookup-member] Admin SDK lookup failed:', adminLookupErr?.message || adminLookupErr);
        }
      }

      // 2. Query Firestore if no match in memory cache or cache was empty
      if (candidateDocs.length === 0) {
        const usersRef = collection(clientDb, 'users');

        if (isMobile) {
          const mobileVariations = [
            sanitizedMobile,
            `+91${sanitizedMobile}`,
            `91${sanitizedMobile}`,
            `0${sanitizedMobile}`,
            `+91 ${sanitizedMobile}`
          ];
          try {
            const snap = await getDocs(query(usersRef, where('mobile', 'in', mobileVariations), limit(5)));
            if (!snap.empty) {
              snap.docs.forEach(d => candidateDocs.push({ id: d.id, uid: d.id, ...d.data() }));
            }
          } catch (e) {}

          // Fallback queries for mobile: alternate fields and direct doc IDs
          if (candidateDocs.length === 0) {
            const directIds = [sanitizedMobile, `life_${sanitizedMobile}`, `offline_${sanitizedMobile}`, `hcrs_imp_${sanitizedMobile}`];
            for (const dId of directIds) {
              try {
                const dSnap = await getDoc(doc(clientDb, 'users', dId));
                if (dSnap.exists()) {
                  candidateDocs.push({ id: dSnap.id, uid: dSnap.id, ...dSnap.data() });
                  break;
                }
              } catch (e) {}
            }
          }
        } else if (isEmail) {
          try {
            const snap = await getDocs(query(usersRef, where('email', '==', rawInput.toLowerCase()), limit(5)));
            if (!snap.empty) {
              snap.docs.forEach(d => candidateDocs.push({ id: d.id, uid: d.id, ...d.data() }));
            }
          } catch (e) {}
        } else {
          // Membership ID or custom ID
          try {
            const snap = await getDocs(query(usersRef, where('membershipId', '==', rawInput), limit(5)));
            if (!snap.empty) {
              snap.docs.forEach(d => candidateDocs.push({ id: d.id, uid: d.id, ...d.data() }));
            }
          } catch (e) {}

          if (candidateDocs.length === 0) {
            try {
              const snap = await getDocs(query(usersRef, where('membershipId', '==', cleanUpper), limit(5)));
              if (!snap.empty) {
                snap.docs.forEach(d => candidateDocs.push({ id: d.id, uid: d.id, ...d.data() }));
              }
            } catch (e) {}
          }

          if (candidateDocs.length === 0) {
            try {
              const snap = await getDocs(query(usersRef, where('highrichId', '==', cleanUpper), limit(5)));
              if (!snap.empty) {
                snap.docs.forEach(d => candidateDocs.push({ id: d.id, uid: d.id, ...d.data() }));
              }
            } catch (e) {}
          }
        }
      }

      if (candidateDocs.length === 0) {
        return res.json({
          success: true,
          found: false,
          diagnostic: `No matching record found in Firestore users for "${rawInput}"`
        });
      }

      // Sort candidate documents to choose the primary active/approved record
      const sorted = [...candidateDocs].sort((a, b) => {
        const isActiveA = (a.status === 'active' || a.isApproved === true) && a.status !== 'deleted';
        const isActiveB = (b.status === 'active' || b.isApproved === true) && b.status !== 'deleted';
        if (isActiveA && !isActiveB) return -1;
        if (isActiveB && !isActiveA) return 1;

        const hasNameA = Boolean(a.name && a.name !== 'Member' && String(a.name).trim().length > 1);
        const hasNameB = Boolean(b.name && b.name !== 'Member' && String(b.name).trim().length > 1);
        const hasMemIdA = Boolean(a.membershipId && String(a.membershipId).toUpperCase().startsWith('HCRS'));
        const hasMemIdB = Boolean(b.membershipId && String(b.membershipId).toUpperCase().startsWith('HCRS'));
        const scoreA = (hasNameA ? 2 : 0) + (hasMemIdA ? 2 : 0);
        const scoreB = (hasNameB ? 2 : 0) + (hasMemIdB ? 2 : 0);
        if (scoreA !== scoreB) return scoreB - scoreA;

        const isOfflineA = String(a.id || '').startsWith('offline_');
        const isOfflineB = String(b.id || '').startsWith('offline_');
        if (!isOfflineA && isOfflineB) return -1;
        if (isOfflineA && !isOfflineB) return 1;

        return 0;
      });

      const best = sorted[0];
      const docEmail = (best?.email || '').trim();
      const targetEmail = docEmail.includes('@') ? docEmail : `${best.mobile || sanitizedMobile || 'user'}@hcrs.society`;

      return res.json({
        success: true,
        found: true,
        user: best,
        targetEmail: targetEmail
      });
    } catch (err: any) {
      console.error("[lookup-member] Error:", err);
      return res.status(500).json({ success: false, error: err.message });
    }
  });

  // ---- ACCESS CONTROL for member-data endpoints --------------------------------------
  // Who is calling? Verified from the Firebase ID token (never from a URL/query flag).
  const getRequestIdentity = async (req: any): Promise<null | {
    uid: string; email: string; mobile: string; aliasMobile: string; isStaff: boolean; isMain: boolean; district: string | null; profileDistrict: string | null;
  }> => {
    const authorization = String(req.headers.authorization || '');
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
    if (!token) return null;
    let decoded: any;
    try { decoded = await admin.auth().verifyIdToken(token); } catch { return null; }
    const email = String(decoded.email || '').toLowerCase();
    let profile: any = {};
    let profileExists = false;
    try {
      if (dbAdmin) {
        const snap = await dbAdmin.collection('users').doc(decoded.uid).get();
        profileExists = snap.exists;
        profile = snap.exists ? snap.data() || {} : {};
      }
    } catch { /* treat as plain member */ }
    const isMain = isMainAdminAccount(email, profile);
    const district = getDistrictAdminDistrict(email);
    const isStaff = isMain || !!district || profile.role === 'admin' || profile.role === 'operator' || profile.isAdmin === true;
    // Login e-mails are <mobile>@hcrs.society, or <mobile>_auth_<suffix>@hcrs.society when the plain one was already taken.
    // The alias form is trusted only when this uid already has a profile record.
    const aliasMobile = profileExists ? (email.match(/^(\d{10})_auth_[a-z0-9]+@hcrs\.society$/) || [])[1] || '' : '';
    const mobile = /^\d{10}@hcrs\.society$/.test(email) ? email.slice(0, 10)
      : (String(profile.mobile || '').replace(/\D/g, '').slice(-10) || aliasMobile);
    const profileDistrict = profile.district ? String(profile.district) : null;
    const aliasMobileRaw = (email.match(/^(\d{10})_(?:auth_[a-z0-9]+|v\d|p\d+)@hcrs\.society$/) || [])[1] || '';
    return { uid: decoded.uid, email, mobile, aliasMobile: aliasMobileRaw, isStaff, isMain, district, profileDistrict };
  };

  // Restrict a members list to what this staff account may see (same rule the admin UI applies).
  const scopeMembersForStaff = (list: any[], who: NonNullable<Awaited<ReturnType<typeof getRequestIdentity>>>) => {
    if (who.isMain) return list;
    if (who.district) return list.filter(m => isDistrictMatch(m.district, who.district));
    return list.filter(m => m.registeredBy === who.uid);
  };

  // In-flight request deduplication promises to avoid overlapping massive Firestore scans
  let membersInFlightPromise: Promise<any[]> | null = null;
  let claimsInFlightPromise: Promise<any[]> | null = null;

  // High-performance database members endpoint with in-memory caching and deduplication
  app.get(["/api/database/members", "/database/members"], async (req, res) => {
    try {
      const who = await getRequestIdentity(req);
      if (!who) return res.status(401).json({ success: false, error: 'Login required' });
      if (!who.isStaff) return res.status(403).json({ success: false, error: 'Admin access required' });
      const now = Date.now();
      const forceFresh = req.query.fresh === 'true';
      
      // If cached data is recent (< CACHE_TTL_MS or 0 when fresh), return immediately
      const minCacheAge = forceFresh ? 0 : CACHE_TTL_MS;
      if (membersMemoryCache && (now - membersMemoryCache.timestamp) < minCacheAge) {
        const scopedCached = scopeMembersForStaff(membersMemoryCache.data, who);
        return res.json({
          success: true,
          count: scopedCached.length,
          cached: true,
          data: scopedCached
        });
      }

      // If an existing fetch is already running, wait for it rather than starting another
      if (!membersInFlightPromise) {
        membersInFlightPromise = (async () => {
          const timeoutPromise = new Promise<any[]>((_, reject) => 
            setTimeout(() => reject(new Error("Firestore members fetch timeout")), 20000)
          );
          const fetchPromise = (async () => {
            const snapshot = await getDocs(collection(clientDb, 'users'));
            return snapshot.docs.map(d => ({ uid: d.id, ...d.data() }));
          })();
          const list = await Promise.race([fetchPromise, timeoutPromise]);
          membersMemoryCache = {
            data: list,
            timestamp: Date.now()
          };
          return list;
        })().finally(() => {
          membersInFlightPromise = null;
        });
      }

      const list = scopeMembersForStaff(await membersInFlightPromise, who);

      return res.json({
        success: true,
        count: list.length,
        cached: false,
        data: list
      });
    } catch (err: any) {
      console.error("[server] /api/database/members fetch error:", err);
      if (membersMemoryCache) {
        const who = await getRequestIdentity(req);
        if (who?.isStaff) {
          const staleList = scopeMembersForStaff(membersMemoryCache.data, who);
          return res.json({ success: true, count: staleList.length, cached: true, stale: true, data: staleList });
        }
      }
      return res.status(500).json({ success: false, error: err?.message || "Failed to query members from database" });
    }
  });

  // Fast Database Claims Retrieval with In-Memory Caching and deduplication
  app.get(["/api/database/claims", "/database/claims"], async (req, res) => {
    try {
      const who = await getRequestIdentity(req);
      if (!who) return res.status(401).json({ success: false, error: 'Login required' });
      const now = Date.now();
      const forceFresh = req.query.fresh === 'true';
      const minCacheAge = forceFresh ? 0 : CACHE_TTL_MS;
      let list: any[] = [];
      if (claimsMemoryCache && (now - claimsMemoryCache.timestamp) < minCacheAge) {
        list = claimsMemoryCache.data;
      } else {
        if (!claimsInFlightPromise) {
          claimsInFlightPromise = (async () => {
            let fetchedList: any[] = [];
            try {
              const snap = await getDocs(collection(clientDb, 'claims'));
              fetchedList = snap.docs.map(d => ({ id: d.id, ...d.data() }));
            } catch (clientErr: any) {
              console.warn("[server] clientDb claims query failed, checking dbAdmin:", clientErr?.message);
              if (dbAdmin) {
                const snap = await dbAdmin.collection('claims').get();
                fetchedList = snap.docs.map((d: any) => ({ id: d.id, ...d.data() }));
              } else {
                throw clientErr;
              }
            }
            claimsMemoryCache = {
              data: fetchedList,
              timestamp: Date.now()
            };
            return fetchedList;
          })().finally(() => {
            claimsInFlightPromise = null;
          });
        }
        list = await claimsInFlightPromise;
      }

      // A normal member may only ever receive THEIR OWN claims, whatever the query says.
      if (!who.isStaff) {
        // Members whose login is a fallback alias (<mobile>_auth_x / _v2 / _pNNNNNN) have no profile on that uid.
        const ownMobile = who.mobile || who.aliasMobile;
        const own = list.filter((c: any) => {
          if (c.uid === who.uid) return true;
          if (ownMobile && c.uid === `offline_${ownMobile}`) return true;
          const cMob = String(c.userMobile || '').replace(/\D/g, '').slice(-10);
          return !!ownMobile && cMob === ownMobile;
        });
        // Flag claims whose recorded owner record no longer exists / was deleted (e.g. an admin removed a duplicate
        // member): the same mobile still owns them, so the member's own view may safely show them.
        const flagged: any[] = [];
        for (const c of own) {
          let ownerGone = false;
          if (c.uid && c.uid !== who.uid && !String(c.uid).startsWith('offline_') && dbAdmin) {
            try {
              const ou = await dbAdmin.collection('users').doc(String(c.uid)).get();
              const od: any = ou.exists ? ou.data() || {} : null;
              const last10 = (v: any) => String(v ?? '').replace(/\D/g, '').slice(-10);
              // Owner missing/deleted, or the owner is just another record of this same mobile (duplicate).
              ownerGone = !od || od.status === 'deleted' || (last10(od.mobile).length === 10 && last10(od.mobile) === last10(who.mobile || c.userMobile));
            } catch { /* leave false */ }
          }
          flagged.push(ownerGone ? { ...c, ownerGone: true } : c);
        }
        return res.json({ success: true, count: flagged.length, cached: false, data: flagged });
      }

      // District-level staff only ever receive the claims of THEIR OWN district.
      if (!who.isMain) {
        const scopeDistrict = who.district || who.profileDistrict;
        if (!scopeDistrict) {
          return res.json({ success: true, count: 0, cached: false, data: [] });
        }
        const cachedMembers: any[] = (membersMemoryCache && Array.isArray(membersMemoryCache.data)) ? membersMemoryCache.data : [];
        const districtByUid = new Map<string, string>();
        const districtByMobile = new Map<string, string>();
        for (const m of cachedMembers) {
          if (m.uid) districtByUid.set(m.uid, m.district);
          const mm = String(m.mobile || '').replace(/\D/g, '').slice(-10);
          if (mm) districtByMobile.set(mm, m.district);
        }
        list = list.filter((c: any) => {
          const cMob = String(c.userMobile || '').replace(/\D/g, '').slice(-10);
          const claimDistrict = c.userDistrict || c.district || districtByUid.get(c.uid) || districtByMobile.get(cMob);
          return isDistrictMatch(claimDistrict, scopeDistrict);
        });
      }

      const { uid, mobile, membershipId } = req.query;
      if (uid || mobile || membershipId) {
        const cleanMob = mobile ? String(mobile).replace(/\D/g, '').slice(-10) : '';
        const targetUid = uid ? String(uid).trim() : '';
        const targetMemId = membershipId ? String(membershipId).trim().toLowerCase() : '';

        const filtered = list.filter((c: any) => {
          if (targetUid && (c.uid === targetUid || c.uid === `offline_${cleanMob}`)) return true;
          if (cleanMob && c.userMobile) {
            const cMob = String(c.userMobile).replace(/\D/g, '').slice(-10);
            if (cMob === cleanMob) return true;
          }
          if (targetMemId && c.membershipId && String(c.membershipId).toLowerCase() === targetMemId) return true;
          return false;
        });

        return res.json({
          success: true,
          count: filtered.length,
          cached: false,
          data: filtered
        });
      }

      return res.json({
        success: true,
        count: list.length,
        cached: false,
        data: list
      });
    } catch (err: any) {
      console.error("[server] /api/database/claims fetch error:", err);
      const whoOnError = await getRequestIdentity(req);
      if (claimsMemoryCache && whoOnError?.isStaff) {
        return res.json({
          success: true,
          count: claimsMemoryCache.data.length,
          cached: true,
          stale: true,
          data: claimsMemoryCache.data
        });
      }
      return res.status(500).json({ success: false, error: err?.message || "Failed to query claims from database" });
    }
  });

  // Fast Database Life-Members Retrieval
  app.get(["/api/database/life-members", "/database/life-members"], async (req, res) => {
    try {
      const who = await getRequestIdentity(req);
      if (!who) return res.status(401).json({ success: false, error: 'Login required' });
      if (!who.isStaff) return res.status(403).json({ success: false, error: 'Admin access required' });
      const isLife = (u: any) => {
        if (!u) return false;
        if (u.membership_type === 'LIFE_MEMBER' || u.membershipType === 'LIFE_MEMBER') return true;
        if (u.isLifeMember || u.is_life_member) return true;
        if (typeof u.membershipId === 'string') {
          const m = u.membershipId.toUpperCase();
          if (m.includes('-LIFE-') || m.startsWith('HCRS-LIFE') || m.includes('-LM-')) return true;
        }
        return false;
      };

      if (membersMemoryCache && Array.isArray(membersMemoryCache.data) && membersMemoryCache.data.length > 0) {
        const lifeList = scopeMembersForStaff(membersMemoryCache.data.filter(isLife), who);
        return res.json({
          success: true,
          count: lifeList.length,
          cached: true,
          data: lifeList
        });
      }

      // Query firestore directly
      const q = query(collection(clientDb, 'users'), where('membership_type', '==', 'LIFE_MEMBER'));
      const snap = await getDocs(q);
      const list = scopeMembersForStaff(snap.docs.map(d => ({ uid: d.id, ...(d.data() as any) })), who);

      return res.json({
        success: true,
        count: list.length,
        cached: false,
        data: list
      });
    } catch (err: any) {
      console.error("[server] /api/database/life-members fetch error:", err);
      return res.status(500).json({ success: false, error: err?.message });
    }
  });

  // API endpoint to automatically resolve and extract direct image URLs from webpages (e.g. ImgBB, PostImages, Google Drive, etc.)
  app.all(["/api/resolve-image-url", "/resolve-image-url"], async (req, res) => {
    const rawTarget = (req.query.url as string) || (req.body && req.body.url) || "";
    if (!rawTarget || typeof rawTarget !== "string") {
      return res.status(400).json({ error: "url query parameter or body is required." });
    }

    let url = rawTarget.trim();

    // 1. Google Drive normalization
    if (url.includes("drive.google.com") || url.includes("docs.google.com")) {
      const driveMatch = url.match(/\/d\/([a-zA-Z0-9_-]+)/) || url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
      if (driveMatch && driveMatch[1]) {
        const fileId = driveMatch[1];
        return res.json({
          success: true,
          resolvedUrl: `https://lh3.googleusercontent.com/d/${fileId}`,
          fallbackUrl: `https://drive.google.com/thumbnail?id=${fileId}&sz=w1600`,
          originalUrl: url,
          type: "google-drive"
        });
      }
    }

    // 2. Direct image check
    if (url.match(/\.(png|jpe?g|gif|webp|svg|bmp)(\?.*)?$/i) || url.includes("i.ibb.co") || url.includes("i.imgur.com") || url.includes("i.postimg.cc")) {
      return res.json({
        success: true,
        resolvedUrl: url,
        originalUrl: url,
        type: "direct-image"
      });
    }

    // 3. Imgur viewer -> direct
    if (url.includes("imgur.com/") && !url.includes("i.imgur.com") && !url.includes("/a/") && !url.includes("/gallery/")) {
      const match = url.match(/imgur\.com\/([a-zA-Z0-9]+)/);
      if (match && match[1]) {
        return res.json({
          success: true,
          resolvedUrl: `https://i.imgur.com/${match[1]}.jpg`,
          originalUrl: url,
          type: "imgur"
        });
      }
    }

    // 4. Dropbox viewer -> raw
    if (url.includes("dropbox.com")) {
      const rawUrl = url.replace(/dl=[01]/, "raw=1");
      return res.json({
        success: true,
        resolvedUrl: rawUrl.includes("raw=1") ? rawUrl : (rawUrl + (rawUrl.includes("?") ? "&raw=1" : "?raw=1")),
        originalUrl: url,
        type: "dropbox"
      });
    }

    // 5. Fetch webpage to extract OpenGraph / Twitter / High-res image tags
    try {
      const fetchController = new AbortController();
      const timeoutId = setTimeout(() => fetchController.abort(), 6000);

      const pageRes = await fetch(url, {
        signal: fetchController.signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8"
        }
      });
      clearTimeout(timeoutId);

      const contentType = pageRes.headers.get("content-type") || "";
      if (contentType.startsWith("image/")) {
        return res.json({
          success: true,
          resolvedUrl: url,
          originalUrl: url,
          type: "direct-content-type"
        });
      }

      const html = await pageRes.text();

      // Look for og:image, twitter:image, image_src, or specific viewers
      const ogMatch = html.match(/<meta\s+[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i) ||
                      html.match(/<meta\s+[^>]*content=["']([^"']+)["'][^>]*property=["']og:image["']/i) ||
                      html.match(/<meta\s+[^>]*name=["']twitter:image["'][^>]*content=["']([^"']+)["']/i) ||
                      html.match(/<link\s+[^>]*rel=["']image_src["'][^>]*href=["']([^"']+)["']/i);

      if (ogMatch && ogMatch[1]) {
        let extracted = ogMatch[1].trim();
        if (extracted.startsWith("//")) extracted = "https:" + extracted;
        else if (extracted.startsWith("/")) {
          try {
            const parsedOrigin = new URL(url).origin;
            extracted = parsedOrigin + extracted;
          } catch {
            // keep extracted as is
          }
        }
        return res.json({
          success: true,
          resolvedUrl: extracted,
          originalUrl: url,
          type: "extracted-opengraph"
        });
      }

      // ImgBB specific viewer selector fallback
      const ibbViewer = html.match(/id=["']image-viewer-image["'][^>]*src=["']([^"']+)["']/i);
      if (ibbViewer && ibbViewer[1]) {
        return res.json({
          success: true,
          resolvedUrl: ibbViewer[1].trim(),
          originalUrl: url,
          type: "extracted-ibb"
        });
      }

      // PostImages main-image selector fallback
      const postImgViewer = html.match(/id=["']main-image["'][^>]*src=["']([^"']+)["']/i);
      if (postImgViewer && postImgViewer[1]) {
        return res.json({
          success: true,
          resolvedUrl: postImgViewer[1].trim(),
          originalUrl: url,
          type: "extracted-postimg"
        });
      }

      // If no tag found, return best guess or proxy
      return res.json({
        success: false,
        resolvedUrl: url,
        originalUrl: url,
        message: "No embedded image metadata found on page"
      });
    } catch (fetchErr: any) {
      console.warn("Failed to scrape webpage for image:", fetchErr.message);
      return res.json({
        success: false,
        resolvedUrl: url,
        originalUrl: url,
        error: fetchErr.message
      });
    }
  });

  let sheetsClient: any = null;

  function getGoogleSheetId(): string {
    let sheetId = (
      process.env.GOOGLE_SHEET_ID || 
      process.env.VITE_GOOGLE_SHEET_ID || 
      process.env.SHEET_ID || 
      process.env.SPREADSHEET_ID || 
      ""
    ).trim();

    if (sheetId) {
      const urlMatch = sheetId.match(/\/d\/([a-zA-Z0-9-_]+)/);
      if (urlMatch && urlMatch[1]) {
        sheetId = urlMatch[1];
      }
    }
    return sheetId;
  }

  function getSheetsClient() {
    if (sheetsClient) return sheetsClient;

    let credentialsPath = path.join(process.cwd(), "google-service-account.json");
    if (!fs.existsSync(credentialsPath)) {
      credentialsPath = path.join(process.cwd(), "service-account.json");
    }

    let credentialsJson: any = null;
    if (fs.existsSync(credentialsPath)) {
      try {
        console.log("[Google Sheets Auth] Loading service account from credentials file:", credentialsPath);
        credentialsJson = JSON.parse(fs.readFileSync(credentialsPath, "utf8"));
      } catch (e: any) {
        console.error("[Google Sheets Auth] Failed to parse service account file:", e.message || e);
      }
    }

    if (!credentialsJson) {
      const envCandidate = (
        process.env.GOOGLE_SERVICE_ACCOUNT_JSON ||
        process.env.VITE_GOOGLE_SERVICE_ACCOUNT_JSON ||
        process.env.GCP_SERVICE_ACCOUNT_KEY ||
        process.env.SERVICE_ACCOUNT_JSON ||
        ""
      ).trim();

      if (envCandidate) {
        try {
          console.log("[Google Sheets Auth] Loading service account from environment variable");
          let raw = envCandidate;

          // Try Base64 decoding if not starting with '{' or '"'
          if (!raw.startsWith('{') && !raw.startsWith('"') && raw.length > 50) {
            try {
              const decoded = Buffer.from(raw, 'base64').toString('utf8');
              if (decoded.includes('"client_email"') || decoded.includes('"private_key"')) {
                raw = decoded.trim();
              }
            } catch (_) {}
          }

          // Handle double-quoted JSON string shells from environment variables
          if (raw.startsWith('"') && raw.endsWith('"')) {
            try {
              const parsedString = JSON.parse(raw);
              if (typeof parsedString === 'string') {
                raw = parsedString.trim();
              }
            } catch (e: any) {
              console.error("[Google Sheets Auth] Failed to unescape double-quoted outer shell:", e.message || e);
            }
          }

          // Repair truncated opening '{' from secret definition if missing
          if (!raw.startsWith('{') && raw.endsWith('}')) {
            raw = '{' + raw;
          }

          credentialsJson = JSON.parse(raw);
        } catch (e: any) {
          console.error("[Google Sheets Auth] Failed to parse service account from env variable:", e.message || e);
        }
      }
    }

    if (!credentialsJson) {
      throw new Error("Google service account credentials not found. On Vercel, please add 'GOOGLE_SERVICE_ACCOUNT_JSON' and 'GOOGLE_SHEET_ID' in Vercel Project Settings -> Environment Variables.");
    }

    console.log("[Google Sheets Auth] Service account email loaded:", credentialsJson.client_email);

    const formattedPrivateKey = typeof credentialsJson.private_key === "string"
      ? credentialsJson.private_key.replace(/\\n/g, "\n")
      : credentialsJson.private_key;

    const auth = new google.auth.JWT({
      email: credentialsJson.client_email,
      key: formattedPrivateKey,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"]
    });

    sheetsClient = google.sheets({ version: "v4", auth });
    return sheetsClient;
  }

  // Helper to extract exact Google API error message
  function extractGoogleApiError(err: any): string {
    if (!err) return "Unknown error occurred";
    if (typeof err === "string") return err;

    const gError = err.response?.data?.error;
    if (gError) {
      if (typeof gError === "string") return gError;
      if (gError.message) {
        const details = gError.errors ? " - " + JSON.stringify(gError.errors) : "";
        return `Google API Error (${gError.code || err.status || 500}): ${gError.message}${details}`;
      }
    }

    if (err.response?.data?.error_description) {
      return `Google Auth Error: ${err.response.data.error_description}`;
    }

    if (err.message) {
      return err.message;
    }

    return JSON.stringify(err);
  }

  // Operation Janamail Diagnostics Endpoint (Supports both /api/janamail/status and /janamail/status)
  app.get(["/api/janamail/status", "/janamail/status"], async (req, res) => {
    const credentialsPath = path.join(process.cwd(), "google-service-account.json");
    const hasEnvJson = !!(
      process.env.GOOGLE_SERVICE_ACCOUNT_JSON || 
      process.env.VITE_GOOGLE_SERVICE_ACCOUNT_JSON || 
      process.env.GCP_SERVICE_ACCOUNT_KEY
    );
    const hasFileJson = fs.existsSync(credentialsPath);
    const sheetId = getGoogleSheetId();

    let authOk = false;
    let authError = null;
    let serviceAccountEmail = null;

    try {
      const client = getSheetsClient();
      authOk = true;
      if (hasFileJson) {
        const c = JSON.parse(fs.readFileSync(credentialsPath, "utf8"));
        serviceAccountEmail = c.client_email;
      } else if (hasEnvJson) {
        let raw = (
          process.env.GOOGLE_SERVICE_ACCOUNT_JSON || 
          process.env.VITE_GOOGLE_SERVICE_ACCOUNT_JSON || 
          process.env.GCP_SERVICE_ACCOUNT_KEY || 
          ""
        ).trim();
        if (raw.startsWith('"') && raw.endsWith('"')) {
          try { raw = JSON.parse(raw); } catch (e) {}
        }
        if (!raw.startsWith('{') && raw.endsWith('}')) raw = '{' + raw;
        const c = JSON.parse(raw);
        serviceAccountEmail = c.client_email;
      }
    } catch (e: any) {
      authError = extractGoogleApiError(e);
    }

    res.json({
      serverRunning: true,
      googleSheetIdConfigured: !!sheetId,
      googleSheetId: sheetId ? `${sheetId.substring(0, 8)}...` : null,
      serviceAccountConfigured: hasEnvJson || hasFileJson,
      serviceAccountEmail,
      authSuccess: authOk,
      authError
    });
  });

  // Operation Janamail Sheets Registration API (Supports both /api/janamail/register and /janamail/register)
  app.post(["/api/janamail/register", "/janamail/register"], async (req, res) => {
    console.log("=== [DEBUG 1/8] Incoming request received at /api/janamail/register ===");
    console.log("Headers:", JSON.stringify(req.headers, null, 2));

    try {
      const {
        fullName,
        name: bodyName,
        mobileNumber,
        phone,
        district,
        placePost,
        place,
        category,
        memberCategory,
        selectedSubject,
        subject,
        template,
        templateName,
        date: bodyDate,
        time: bodyTime,
        dateTime,
        gmailLaunchStatus,
        emailStatus,
        status,
        bypassDuplicateCheck
      } = req.body || {};

      console.log("=== [DEBUG 2/8] Parsed registration data ===", JSON.stringify({
        fullName,
        mobileNumber,
        district,
        placePost,
        category,
        selectedSubject,
        template,
        dateTime,
        gmailLaunchStatus,
        bypassDuplicateCheck
      }, null, 2));

      const inputName = fullName || bodyName;
      const inputMobile = mobileNumber || phone;

      if (!inputName || !inputMobile) {
        console.warn("[Google Sheets Flow] Validation failed: Full Name or Mobile Number missing");
        return res.status(400).json({ error: "Full Name and Mobile Number are required." });
      }

      const sheetId = getGoogleSheetId();

      console.log("=== [DEBUG 3/8] Spreadsheet ID used ===", sheetId || "MISSING");

      if (!sheetId) {
        console.error("[Google Sheets Flow ERROR] GOOGLE_SHEET_ID environment variable is missing on server.");
        return res.status(500).json({
          error: "GOOGLE_SHEET_ID environment variable is missing on the server. On Vercel, please add GOOGLE_SHEET_ID in Project Settings -> Environment Variables."
        });
      }

      // Safe initialization of Sheets client
      let sheets;
      try {
        sheets = getSheetsClient();
        console.log("[Google Sheets Flow] Google Sheets authentication client initialized successfully.");
      } catch (authErr: any) {
        const exactAuthError = extractGoogleApiError(authErr);
        console.error("=== [DEBUG 7/8] Complete Google API Auth error ===", authErr.response?.data || authErr);
        console.error("=== [DEBUG 8/8] Full server stack trace ===", authErr.stack);
        return res.status(500).json({
          error: `Google Sheets Authentication Error: ${exactAuthError}`
        });
      }

      const range = "Sheet1!A:Z";
      console.log("=== [DEBUG 4/8] Worksheet name / Target Range used ===", range);

      // Duplicate check (bypassed if bypassDuplicateCheck is true or in testing mode)
      const shouldBypassDuplicate = bypassDuplicateCheck === true;
      let isDuplicate = false;

      if (!shouldBypassDuplicate) {
        try {
          console.log("[Google Sheets Flow] Executing duplicate check against sheet...");
          const getRes = await sheets.spreadsheets.values.get({
            spreadsheetId: sheetId,
            range: "A:Z",
          });
          const rows = getRes.data.values;
          if (rows && Array.isArray(rows)) {
            const getNormalizedPhone = (phoneStr: string) => {
              const digits = String(phoneStr).replace(/\D/g, "");
              return digits.length >= 10 ? digits.slice(-10) : digits;
            };
            const cleanInput = getNormalizedPhone(inputMobile);
            if (cleanInput) {
              for (const row of rows) {
                if (row && Array.isArray(row)) {
                  for (const cell of row) {
                    const cleanCellVal = getNormalizedPhone(cell);
                    if (cleanCellVal && cleanCellVal === cleanInput && cleanCellVal.match(/^\d+$/)) {
                      isDuplicate = true;
                      break;
                    }
                  }
                  if (isDuplicate) break;
                }
              }
            }
          }
        } catch (sheetErr: any) {
          const checkErr = extractGoogleApiError(sheetErr);
          console.warn("[Google Sheets Flow] Duplicate check read warning:", checkErr);
        }
      } else {
        console.log("[Google Sheets Flow] Duplicate check bypassed.");
      }

      if (isDuplicate) {
        console.warn("[Google Sheets Flow REJECTED] Duplicate entry detected for mobile:", inputMobile);
        return res.status(400).json({
          error: "നിങ്ങൾ ഈ മൊബൈൽ നമ്പർ ഉപയോഗിച്ച് ഇതിനകം പങ്കാളിത്തം രേഖപ്പെടുത്തിയിട്ടുണ്ട്! (You have already registered/participated using this mobile number!)",
          code: "DUPLICATE_REGISTRATION",
          isDuplicate: true
        });
      }

      try {
        const now = new Date();
        const defaultDateStr = now.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" });
        const defaultTimeStr = now.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" });

        let dateVal = bodyDate || "";
        let timeVal = bodyTime || "";

        if (!dateVal || !timeVal) {
          if (dateTime && typeof dateTime === "string") {
            if (dateTime.includes(",")) {
              const parts = dateTime.split(",");
              if (!dateVal) dateVal = parts[0].trim();
              if (!timeVal && parts[1]) timeVal = parts[1].trim();
            } else if (dateTime.includes("T")) {
              const parts = dateTime.split("T");
              if (!dateVal) dateVal = parts[0].trim();
              if (!timeVal && parts[1]) timeVal = parts[1].replace("Z", "").trim();
            } else {
              if (!dateVal) dateVal = dateTime;
            }
          }
        }

        if (!dateVal) dateVal = defaultDateStr;
        if (!timeVal) timeVal = defaultTimeStr;

        const userFullName = inputName;
        const userMobile = inputMobile;
        const userDistrict = district || "";
        const userPlace = placePost || place || "";
        const userCategory = category || memberCategory || "";
        const userSubject = selectedSubject || subject || "";
        const userTemplate = template || templateName || "Template 1";
        const userEmailStatus = gmailLaunchStatus || emailStatus || status || "Launched";
        const userHistory = req.body?.history || req.body?.registrationHistory || req.body?.historyLog || "";

        // Read master header row from Sheet1 Row 1
        let masterHeaders: string[] = [];
        try {
          const headerRes = await sheets.spreadsheets.values.get({
            spreadsheetId: sheetId,
            range: "Sheet1!1:1"
          });
          if (headerRes.data.values && headerRes.data.values[0] && Array.isArray(headerRes.data.values[0])) {
            masterHeaders = headerRes.data.values[0].map((h: any) => String(h || ""));
          }
        } catch (headerErr) {
          console.warn("[Google Sheets Flow] Failed to read header row from Sheet1, using fallback headers:", headerErr);
        }

        if (masterHeaders.length === 0) {
          masterHeaders = [
            "DATE",
            "Time",
            "Name",
            "Mobile",
            "District",
            "Place",
            "Member Category",
            "Subject",
            "Template",
            "Email Status"
          ];
        }

        // Map form values to matching header column name
        const mapHeaderToValue = (rawHeader: string): string => {
          const clean = String(rawHeader || "").trim();
          const norm = clean.toLowerCase().replace(/[^a-z0-9]/g, "");

          if (!norm) return "";

          if (norm.includes("date") && norm.includes("time")) return `${dateVal}, ${timeVal}`;
          if (norm.includes("date")) return dateVal;
          if (norm.includes("time")) return timeVal;
          if (norm.includes("name")) return userFullName;
          if (norm.includes("mobile") || norm.includes("phone")) return userMobile;
          if (norm.includes("district")) return userDistrict;
          if (norm.includes("place") || norm.includes("post")) return userPlace;
          if (norm.includes("category")) return userCategory;
          if (norm.includes("subject")) return userSubject;
          if (norm.includes("history")) return userHistory;
          if (norm.includes("template")) return userTemplate;
          if (norm.includes("status") || norm.includes("email") || norm.includes("gmail")) return userEmailStatus;

          // Direct lookup in req.body for custom header names
          if (req.body && typeof req.body === "object") {
            for (const key of Object.keys(req.body)) {
              if (key.toLowerCase().replace(/[^a-z0-9]/g, "") === norm) {
                const val = req.body[key];
                return val !== undefined && val !== null ? String(val) : "";
              }
            }
          }

          return "";
        };

        const rowData = masterHeaders.map(h => mapHeaderToValue(h));

        console.log("=== [DEBUG 5/8] Master Headers from Sheet1 ===", masterHeaders);
        console.log("=== [DEBUG 5/8] Dynamically mapped payload to append ===", JSON.stringify(rowData, null, 2));

        const appendRes = await sheets.spreadsheets.values.append({
          spreadsheetId: sheetId,
          range,
          valueInputOption: "USER_ENTERED",
          insertDataOption: "INSERT_ROWS",
          requestBody: {
            values: [rowData]
          }
        });

        console.log("=== [DEBUG 6/8] After append() returns ===");
        console.log("Append result data:", JSON.stringify(appendRes.data, null, 2));

        return res.json({
          success: true,
          message: "Row successfully appended to Google Sheet.",
          payloadSent: rowData,
          details: appendRes.data
        });
      } catch (appendErr: any) {
        const exactAppendError = extractGoogleApiError(appendErr);
        console.error("=== [DEBUG 7/8] Complete Google API Error ===");
        console.error("  Error message:", exactAppendError);
        console.error("  Status Code:", appendErr.status || appendErr.code || 500);
        console.error("  Response Data:", JSON.stringify(appendErr.response?.data || null, null, 2));
        console.error("=== [DEBUG 8/8] Full server stack trace ===");
        console.error(appendErr.stack);
        
        return res.status(500).json({
          error: `Google Sheets Append Error: ${exactAppendError}`,
          rawGoogleError: appendErr.response?.data || null,
          statusCode: appendErr.status || appendErr.code || 500
        });
      }
    } catch (err: any) {
      const exactErr = extractGoogleApiError(err);
      console.error("=== [DEBUG 7/8] Complete Unhandled Error ===", exactErr);
      console.error("=== [DEBUG 8/8] Full server stack trace ===");
      console.error(err.stack);
      return res.status(500).json({
        error: `Internal Registration Error: ${exactErr}`
      });
    }
  });

  // ============================================================================
  // RAZORPAY PAYMENT ENDPOINTS (STRICT BUSINESS RULES & Cryptographic Verification)
  // 1. Registration Fee = ₹200 (Fixed: 20000 paise)
  // 2. Renewal Fee = ₹100 (Fixed: 10000 paise)
  // Server-side signature verification + Razorpay API fetch + Firestore write.
  // ============================================================================

  function getRazorpayCredentials() {
    let rawKeyId = (process.env.RAZORPAY_KEY_ID || process.env.VITE_RAZORPAY_KEY_ID || "").trim();
    let rawKeySecret = (process.env.RAZORPAY_KEY_SECRET || "").trim();

    // Smart-parsing if user entered "KeyID,KeySecret" together in one variable
    if (rawKeyId.includes(",")) {
      const parts = rawKeyId.split(",").map(p => p.trim()).filter(Boolean);
      if (parts.length >= 2) {
        rawKeyId = parts[0];
        if (!rawKeySecret || rawKeySecret === rawKeyId || rawKeySecret.includes(",")) {
          rawKeySecret = parts[1];
        }
      }
    }

    if (rawKeySecret.includes(",")) {
      const parts = rawKeySecret.split(",").map(p => p.trim()).filter(Boolean);
      if (parts.length >= 2) {
        if (!rawKeyId || rawKeyId.includes(",")) rawKeyId = parts[0];
        rawKeySecret = parts[1];
      }
    }

    rawKeyId = rawKeyId.replace(/^["']|["']$/g, "").trim();
    rawKeySecret = rawKeySecret.replace(/^["']|["']$/g, "").trim();

    return { keyId: rawKeyId, keySecret: rawKeySecret };
  }

  app.get(["/api/razorpay/config", "/razorpay/config"], (_req, res) => {
    const { keyId, keySecret } = getRazorpayCredentials();
    return res.json({
      keyId,
      hasKeySecret: !!keySecret && keySecret.length >= 8
    });
  });

  app.post(["/api/registration/prepare", "/registration/prepare"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Registration database is unavailable' });
      const authorization = String(req.headers.authorization || '');
      const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      if (!token) return res.status(401).json({ error: 'Registration authentication is required' });
      const decoded = await admin.auth().verifyIdToken(token);
      const profile = sanitizeRegistrationProfile(req.body?.profile || {});
      if (!isCompleteRegistrationProfile(profile)) return res.status(400).json({ error: 'Registration profile is incomplete' });
      const tokenEmail = String(decoded.email || '').trim().toLowerCase();
      // The Firebase login identity is always <mobile>@hcrs.society; profile.email is only a contact email.
      const expectedEmail = `${profile.mobile}@hcrs.society`;
      if (tokenEmail !== expectedEmail) return res.status(403).json({ error: 'Authenticated account does not match the registration profile' });
      const mobileMatches = await dbAdmin.collection('users').where('mobile', '==', profile.mobile).limit(10).get();
      const existingMember = mobileMatches.docs.find(doc => doc.id !== decoded.uid && String((doc.data() || {}).membershipId || '').trim());
      if (existingMember) return res.status(409).json({ error: 'This mobile number is already registered. Please use Login.' });
      await dbAdmin.collection('registration_attempts').doc(decoded.uid).set({
        uid: decoded.uid, profile, status: 'PREPARED',
        createdAt: admin.firestore.FieldValue.serverTimestamp(), updatedAt: admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      return res.json({ success: true, uid: decoded.uid, mobile: profile.mobile });
    } catch (err: any) {
      console.error('[Registration Prepare] Error:', err?.message || err);
      return res.status(500).json({ error: 'Failed to prepare recoverable registration' });
    }
  });

  app.post(["/api/registration/recover-captured", "/registration/recover-captured"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Registration database is unavailable' });
      const authorization = String(req.headers.authorization || '');
      const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      if (!token) return res.status(401).json({ error: 'Registration authentication is required' });
      const decoded = await admin.auth().verifyIdToken(token);
      const attemptSnap = await dbAdmin.collection('registration_attempts').doc(decoded.uid).get();
      const attempt: any = attemptSnap.exists ? attemptSnap.data() || {} : {};
      const mobile = cleanTenDigitMobile(attempt.profile?.mobile);
      if (!/^\d{10}$/.test(mobile)) return res.status(409).json({ error: 'Recoverable registration profile was not found' });
      const { keyId, keySecret } = getRazorpayCredentials();
      if (!keyId || !keySecret) return res.status(503).json({ error: 'Razorpay credentials are unavailable' });
      const authHeader = 'Basic ' + Buffer.from(`${keyId}:${keySecret}`).toString('base64');
      const nowSeconds = Math.floor(Date.now() / 1000);
      const fromSeconds = nowSeconds - (14 * 24 * 60 * 60);
      const candidates: any[] = [];
      for (let skip = 0; skip < 1000; skip += 100) {
        const paymentResponse = await fetch(`https://api.razorpay.com/v1/payments?from=${fromSeconds}&to=${nowSeconds}&count=100&skip=${skip}`, { headers: { Authorization: authHeader } });
        const body: any = await paymentResponse.json().catch(() => ({}));
        if (!paymentResponse.ok) return res.status(502).json({ error: body?.error?.description || 'Razorpay recovery lookup failed' });
        const items: any[] = Array.isArray(body.items) ? body.items : [];
        for (const payment of items) {
          if (String(payment.status) !== 'captured' || Number(payment.amount) !== 20000 || !payment.order_id) continue;
          const orderResponse = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(payment.order_id)}`, { headers: { Authorization: authHeader } });
          if (!orderResponse.ok) continue;
          const order: any = await orderResponse.json();
          const notes = order.notes || payment.notes || {};
          if (String(notes.paymentType || '') !== 'registration' || cleanTenDigitMobile(notes.mobile) !== mobile) continue;
          const paymentDoc = await dbAdmin.collection('payments').doc(String(payment.id)).get();
          const paymentData: any = paymentDoc.exists ? paymentDoc.data() || {} : {};
          if (paymentData.memberId && paymentData.memberId !== decoded.uid) continue;
          candidates.push({ payment, order });
        }
        if (items.length < 100) break;
      }
      const candidateResult = classifyCapturedRegistrationCandidates(candidates);
      if (candidateResult.status === 'none') return res.json({ success: true, recovered: false });
      if (candidateResult.status === 'ambiguous') return res.status(409).json({ error: 'Multiple captured registration payments match this mobile. Admin review is required; do not pay again.' });
      const { payment, order } = candidateResult.candidate!;
      const capturedAt = payment.created_at ? new Date(Number(payment.created_at) * 1000) : new Date();
      const receiptNo = String(order.receipt || `RCP-REG-${String(payment.id).slice(-8).toUpperCase()}`);
      const finalized = await finalizePreparedRegistration({
        uid: decoded.uid, paymentId: String(payment.id), orderId: String(payment.order_id), capturedAt,
        receiptNo, method: payment.method || 'Razorpay', source: 'captured-registration-recovery'
      });
      return res.json({ success: true, recovered: true, paymentDetails: {
        paymentAmount: 200, paymentId: payment.id, orderId: payment.order_id,
        transactionId: payment.id, paymentTime: capturedAt.toISOString(), paymentMethod: 'Razorpay',
        paymentStatus: 'Active', receiptNumber: receiptNo, memberId: decoded.uid, membershipId: finalized.membershipId
      }});
    } catch (err: any) {
      console.error('[Registration Recovery] Error:', err?.message || err);
      return res.status(500).json({ error: err?.message || 'Failed to recover captured registration payment' });
    }
  });

  // ORPHAN AUTH RECOVERY
  // Registration creates the mobile-based Firebase Auth login BEFORE payment (the
  // ID token is needed to prepare a recoverable checkout). If the person leaves or
  // the payment fails, that login stays behind without any membership profile, and
  // every later attempt (self-registration with another PIN, or admin Fast Entry
  // with the default PIN) failed with "already registered". An Auth login that has
  // no membership attached carries no value, so its PIN may safely be re-issued.
  const ORPHAN_ATTEMPT_COOLDOWN_MS = 10 * 60 * 1000;

  const resolveOrphanAuthByMobile = async (rawMobile: any, newPin: string, options: { respectCooldown: boolean }) => {
    if (!dbAdmin) return { status: 'unavailable' as const };
    const mobile = cleanTenDigitMobile(rawMobile);
    if (!/^\d{10}$/.test(mobile)) return { status: 'invalid' as const };
    if (!/^.{6,}$/.test(newPin)) return { status: 'invalid' as const };
    const email = `${mobile}@hcrs.society`;
    let authUser: any;
    try {
      authUser = await admin.auth().getUserByEmail(email);
    } catch (e: any) {
      if (e?.code === 'auth/user-not-found') return { status: 'none' as const };
      throw e;
    }
    // A real member holds a membership ID on any profile with this mobile (or this UID).
    const [byMobile, byUid] = await Promise.all([
      dbAdmin.collection('users').where('mobile', '==', mobile).limit(10).get(),
      dbAdmin.collection('users').doc(authUser.uid).get()
    ]);
    const hasMembership = (d: any) => String(((d.data && d.data()) || {}).membershipId || '').trim().length > 0;
    if (byMobile.docs.some(hasMembership) || (byUid.exists && hasMembership(byUid))) {
      return { status: 'member' as const, uid: authUser.uid };
    }
    if (options.respectCooldown) {
      const attempt = await dbAdmin.collection('registration_attempts').doc(authUser.uid).get();
      const updated: any = attempt.exists ? (attempt.data() || {}).updatedAt : null;
      const updatedMs = updated && typeof updated.toMillis === 'function' ? updated.toMillis() : 0;
      if (updatedMs && Date.now() - updatedMs < ORPHAN_ATTEMPT_COOLDOWN_MS) {
        return { status: 'in_progress' as const, uid: authUser.uid };
      }
    }
    await admin.auth().updateUser(authUser.uid, { password: newPin });
    return { status: 'reset' as const, uid: authUser.uid };
  };

  // Self-registration: unpaid leftover login for this mobile -> set the PIN the person typed now.
  app.post(["/api/registration/reclaim-orphan", "/registration/reclaim-orphan"], async (req, res) => {
    try {
      const result = await resolveOrphanAuthByMobile(req.body?.mobile, String(req.body?.pin || ''), { respectCooldown: true });
      if (result.status === 'reset') return res.json({ success: true, status: 'reset' });
      if (result.status === 'none') return res.json({ success: true, status: 'none' });
      if (result.status === 'member') return res.status(409).json({ error: 'This mobile number is already a registered member. Please use Login.', status: 'member' });
      if (result.status === 'in_progress') return res.status(409).json({ error: 'A registration for this mobile was started a few minutes ago. Please wait 10 minutes and try again, or use your previous PIN.', status: 'in_progress' });
      return res.status(400).json({ error: 'Valid mobile number and a PIN of at least 6 characters are required.' });
    } catch (err: any) {
      console.error('[Reclaim Orphan] Error:', err?.message || err);
      return res.status(500).json({ error: 'Could not recover the unfinished registration.' });
    }
  });

  // Admin / operator Fast Entry: unpaid leftover login -> reset to the default PIN so the profile can be completed.
  app.post(["/api/admin/resolve-orphan-auth", "/admin/resolve-orphan-auth"], async (req, res) => {
    try {
      const staff = await authorizeStaffRequest(req);
      if (!staff.ok) return res.status(staff.status).json({ error: staff.error });
      const defaultPin = '123456';
      const result = await resolveOrphanAuthByMobile(req.body?.mobile, defaultPin, { respectCooldown: false });
      if (result.status === 'reset') return res.json({ success: true, status: 'reset', uid: result.uid });
      if (result.status === 'none') return res.json({ success: true, status: 'none' });
      if (result.status === 'member') return res.status(409).json({ error: 'This mobile number already belongs to a registered member.', status: 'member' });
      return res.status(400).json({ error: 'Valid mobile number is required.' });
    } catch (err: any) {
      console.error('[Resolve Orphan Auth] Error:', err?.message || err);
      return res.status(500).json({ error: 'Could not resolve the unfinished account.' });
    }
  });

  // Verified staff (main admin, district admin, admin, operator) from the Bearer token.
  const authorizeStaffRequest = async (req: any): Promise<{ ok: true; uid: string; email: string; profile: any } | { ok: false; status: number; error: string }> => {
    if (!dbAdmin) return { ok: false, status: 503, error: 'Database unavailable' };
    const authorization = String(req.headers.authorization || '');
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
    if (!token) return { ok: false, status: 401, error: 'Authentication required' };
    let decoded: any;
    try { decoded = await admin.auth().verifyIdToken(token); } catch { return { ok: false, status: 401, error: 'Invalid session' }; }
    const callerSnap = await dbAdmin.collection('users').doc(decoded.uid).get();
    const profile: any = callerSnap.exists ? callerSnap.data() || {} : {};
    const email = String(decoded.email || '').toLowerCase();
    const allowed = isMainAdminAccount(email, profile) || !!getDistrictAdminDistrict(email) ||
      profile.role === 'admin' || profile.role === 'operator' || profile.isAdmin === true;
    if (!allowed) return { ok: false, status: 403, error: 'Admin access required' };
    return { ok: true, uid: decoded.uid, email, profile };
  };

  // Admin Fast Entry: the server (not the browser) writes the active member profile.
  // Browsers may no longer create their own active/paid profile (see firestore.rules).
  app.post(["/api/admin/fast-entry-profile", "/admin/fast-entry-profile"], async (req, res) => {
    try {
      const staff = await authorizeStaffRequest(req);
      if (!staff.ok) return res.status(staff.status).json({ error: staff.error });
      const uid = String(req.body?.uid || '').trim();
      const input = req.body?.profile || {};
      const mobile = cleanTenDigitMobile(input.mobile);
      if (!uid || !/^\d{10}$/.test(mobile) || String(input.name || '').trim().length < 2) {
        return res.status(400).json({ error: 'uid, valid mobile and name are required' });
      }
      const authUser = await admin.auth().getUser(uid);
      if (String(authUser.email || '').toLowerCase() !== `${mobile}@hcrs.society`) {
        return res.status(403).json({ error: 'Authentication account does not match this mobile number' });
      }
      const sameMobile = await dbAdmin!.collection('users').where('mobile', '==', mobile).limit(10).get();
      const conflict = sameMobile.docs.find(d => d.id !== uid && String((d.data() || {}).membershipId || '').trim());
      if (conflict) return res.status(409).json({ error: 'This mobile is already linked to another membership' });
      const toTs = (v: any) => { const d = new Date(v); return Number.isNaN(d.getTime()) ? admin.firestore.FieldValue.serverTimestamp() : admin.firestore.Timestamp.fromDate(d); };
      const text = (v: any) => String(v ?? '').trim();
      // Payment mode. Only the main admin may attest a member directly; everyone else must
      // supply a captured Razorpay payment (auto-approved) or a QR transaction id / old
      // membership receipt number (stays PENDING until the main admin approves).
      const isMain = isMainAdminAccount(staff.email, staff.profile);
      let mode = text(req.body?.paymentMode).toLowerCase();
      if (!mode) mode = isMain ? 'admin' : '';
      if (mode === 'admin' && !isMain) return res.status(403).json({ error: 'Payment details are required.' });
      if (!['admin', 'razorpay', 'qr', 'old'].includes(mode)) return res.status(400).json({ error: 'Choose a payment method.' });
      const paymentRef = text(req.body?.paymentRef).slice(0, 80);
      let statusFields: any = { status: 'active', isPaid: true, isApproved: true, paymentMethod: 'Admin Fast Entry', paymentStatus: 'ADMIN_ATTESTED', membership_type: 'ADHOC_MEMBER' };
      let registrationDate: any = toTs(input.registrationDate);
      let expiryDate: any = toTs(input.expiryDate);
      let razorpayPayment: any = null;
      if (mode === 'razorpay') {
        if (!/^pay_[A-Za-z0-9]{6,}$/.test(paymentRef)) return res.status(400).json({ error: 'Valid Razorpay Payment ID (pay_...) is required.' });
        const { keyId, keySecret } = getRazorpayCredentials();
        if (!keyId || !keySecret) return res.status(503).json({ error: 'Razorpay verification is unavailable' });
        const rp = new Razorpay({ key_id: keyId, key_secret: keySecret });
        const payment: any = await rp.payments.fetch(paymentRef);
        if (!payment || payment.status !== 'captured' || Number(payment.amount) !== 20000) {
          return res.status(400).json({ error: 'Captured ₹200 Razorpay payment could not be verified.' });
        }
        const used = await dbAdmin!.collection('payments').doc(paymentRef).get();
        if (used.exists) return res.status(409).json({ error: 'This Razorpay payment has already been used.' });
        const capturedAt = payment.created_at ? new Date(Number(payment.created_at) * 1000) : new Date();
        const expiry = new Date(capturedAt); expiry.setFullYear(expiry.getFullYear() + 1);
        registrationDate = admin.firestore.Timestamp.fromDate(capturedAt);
        expiryDate = admin.firestore.Timestamp.fromDate(expiry);
        statusFields = { status: 'active', isPaid: true, isApproved: true, paymentMethod: 'Razorpay', paymentStatus: 'PAID', paymentId: paymentRef, transactionId: paymentRef, membership_type: 'ADHOC_MEMBER' };
        razorpayPayment = { id: paymentRef, amount: Number(payment.amount) / 100, mobile };
      } else if (mode === 'qr') {
        if (paymentRef.length < 6) return res.status(400).json({ error: 'QR transaction / UTR ID is required.' });
        statusFields = { status: 'pending', isPaid: false, isApproved: false, paymentMethod: 'QR / UPI', paymentStatus: 'PENDING_ADMIN_APPROVAL', transactionId: paymentRef, membership_type: 'ADHOC_MEMBER' };
      } else if (mode === 'old') {
        if (paymentRef.length < 2) return res.status(400).json({ error: 'Old membership receipt number is required.' });
        statusFields = { status: 'pending', isPaid: false, isApproved: false, paymentMethod: 'Old Membership', paymentStatus: 'PENDING_ADMIN_APPROVAL', transactionId: `OLD-${paymentRef}`, oldReceiptNo: paymentRef, membership_type: 'OLD_MEMBER' };
      }
      await dbAdmin!.collection('users').doc(uid).set({
        uid, name: text(input.name), mobile, email: '', address: '', pincode: '', postOffice: '',
        bloodGroup: '', gender: '', dob: '',
        state: text(input.state), district: text(input.district), assemblyConstituency: text(input.assemblyConstituency),
        sponsorName: text(input.sponsorName), sponsorMobile: text(input.sponsorMobile),
        membershipId: text(input.membershipId), serialNo: Number(input.serialNo) || 0,
        isAdmin: false, role: 'member',
        registrationDate, expiryDate,
        registeredBy: staff.uid, registeredByName: text(input.registeredByName) || 'District Admin',
        waStatus: 'Pending', stateCode: text(input.stateCode) || 'KL',
        districtCode: text(input.districtCode), constituencyCode: text(input.constituencyCode),
        isQuotaCounted: input.isQuotaCounted === true,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        ...statusFields
      }, { merge: true });
      if (razorpayPayment) {
        await dbAdmin!.collection('payments').doc(razorpayPayment.id).set({
          paymentId: razorpayPayment.id, amount: razorpayPayment.amount, mobile, uid, source: 'district_fast_entry',
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
      }
      membersMemoryCache = null;
      return res.json({ success: true, uid });
    } catch (err: any) {
      console.error('[Fast Entry Profile] Error:', err?.message || err);
      return res.status(500).json({ error: 'Could not save the member profile.' });
    }
  });

  // ---- FORGOT PASSWORD (email link to the address saved in the member profile) ----------
  const resetRateBuckets = new Map<string, number[]>();
  const rateLimited = (key: string, max: number, windowMs: number) => {
    const now = Date.now();
    const recent = (resetRateBuckets.get(key) || []).filter(t => now - t < windowMs);
    if (recent.length >= max) { resetRateBuckets.set(key, recent); return true; }
    recent.push(now);
    resetRateBuckets.set(key, recent);
    return false;
  };
  const isRealEmail = (v: any) => {
    const e = String(v || '').trim().toLowerCase();
    return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && !e.endsWith('@hcrs.society');
  };
  const maskEmail = (e: string) => {
    const [name, domain] = e.split('@');
    return `${name.slice(0, 2)}${'*'.repeat(Math.max(2, name.length - 2))}@${domain}`;
  };
  const sendTransactionalEmail = async (to: string, subject: string, html: string): Promise<boolean> => {
    // Brevo (free tier) HTTP API. Needs BREVO_API_KEY and a verified sender (MAIL_FROM_EMAIL).
    const apiKey = (process.env.BREVO_API_KEY || '').trim();
    const fromEmail = (process.env.MAIL_FROM_EMAIL || '').trim();
    if (!apiKey || !fromEmail) return false;
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': apiKey, 'Content-Type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { name: (process.env.MAIL_FROM_NAME || 'HCRS').trim(), email: fromEmail },
        to: [{ email: to }], subject, htmlContent: html
      })
    });
    if (!response.ok) {
      console.error('[Mail] Brevo send failed:', response.status, (await response.text().catch(() => '')).slice(0, 300));
      return false;
    }
    return true;
  };

  app.post(["/api/forgot-password", "/forgot-password"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ success: false, code: 'UNAVAILABLE' });
      const mobile = cleanTenDigitMobile(req.body?.mobile);
      if (!/^\d{10}$/.test(mobile)) return res.status(400).json({ success: false, code: 'INVALID_MOBILE' });
      const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
      if (rateLimited(`m:${mobile}`, 3, 60 * 60 * 1000) || rateLimited(`ip:${ip}`, 15, 60 * 60 * 1000)) {
        return res.status(429).json({ success: false, code: 'RATE_LIMITED' });
      }

      const matches = await dbAdmin.collection('users').where('mobile', '==', mobile).limit(10).get();
      const candidates = matches.docs.filter(d => (d.data() || {}).status !== 'deleted');
      const target = candidates.find(d => String((d.data() || {}).membershipId || '').trim()) || candidates[0];
      if (!target) return res.json({ success: false, code: 'NOT_FOUND' });

      const email = String((target.data() || {}).email || '').trim().toLowerCase();
      if (!isRealEmail(email)) return res.json({ success: false, code: 'NO_EMAIL' });

      if (!(process.env.BREVO_API_KEY || '').trim() || !(process.env.MAIL_FROM_EMAIL || '').trim()) {
        console.error('[Forgot Password] BREVO_API_KEY / MAIL_FROM_EMAIL are not configured.');
        return res.status(503).json({ success: false, code: 'EMAIL_NOT_CONFIGURED' });
      }

      const rawToken = crypto.randomBytes(32).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      await dbAdmin.collection('password_resets').doc(tokenHash).set({
        uid: target.id, mobile, used: false,
        expiresAt: Date.now() + 30 * 60 * 1000,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });

      const baseUrl = (process.env.APP_BASE_URL || `https://${req.headers['x-forwarded-host'] || req.headers.host}`).replace(/\/+$/, '');
      const link = `${baseUrl}/?resetPin=${rawToken}`;
      const name = String((target.data() || {}).name || 'Member');
      const sent = await sendTransactionalEmail(
        email,
        'HCRS - പാസ്‌വേഡ് റീസെറ്റ് ലിങ്ക് (Password reset)',
        `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto;color:#182238">
          <h2 style="color:#1e66dc">HIGHRICH COMMUNITY REVIVAL SOCIETY</h2>
          <p>നമസ്കാരം ${name.replace(/[<>&]/g, '')},</p>
          <p>താങ്കളുടെ HCRS അക്കൗണ്ടിന് (മൊബൈൽ ${mobile}) പുതിയ പാസ്‌വേഡ് സെറ്റ് ചെയ്യാൻ താഴെയുള്ള ബട്ടൺ ക്ലിക്ക് ചെയ്യുക. ഈ ലിങ്ക് 30 മിനിറ്റ് മാത്രം പ്രവർത്തിക്കും, ഒരു തവണ മാത്രം ഉപയോഗിക്കാം.</p>
          <p style="text-align:center;margin:28px 0"><a href="${link}" style="background:#1e66dc;color:#fff;padding:12px 22px;border-radius:8px;text-decoration:none;font-weight:bold">പുതിയ പാസ്‌വേഡ് സെറ്റ് ചെയ്യുക</a></p>
          <p style="font-size:12px;color:#64748b">You asked to reset your HCRS password. This link works once for 30 minutes. If you did not request this, ignore this email — your password will not change.</p>
        </div>`
      );
      if (!sent) return res.status(502).json({ success: false, code: 'EMAIL_FAILED' });
      return res.json({ success: true, maskedEmail: maskEmail(email) });
    } catch (err: any) {
      console.error('[Forgot Password] Error:', err?.message || err);
      return res.status(500).json({ success: false, code: 'ERROR' });
    }
  });

  app.post(["/api/reset-pin-with-token", "/reset-pin-with-token"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ success: false, error: 'Service unavailable' });
      const rawToken = String(req.body?.token || '').trim();
      const newPin = String(req.body?.newPin || '').trim();
      if (!/^[a-f0-9]{64}$/.test(rawToken)) return res.status(400).json({ success: false, error: 'ലിങ്ക് ശരിയല്ല. (Invalid link)' });
      if (!/^\d{6}$/.test(newPin)) return res.status(400).json({ success: false, error: 'പാസ്‌വേഡ് 6 അക്ക സംഖ്യയായിരിക്കണം. (PIN must be 6 digits)' });
      if (newPin === '123456') return res.status(400).json({ success: false, error: 'ലളിതമായ 123456 ഒഴിവാക്കി മറ്റൊരു 6 അക്ക പാസ്‌വേഡ് തിരഞ്ഞെടുക്കുക.' });

      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const tokenRef = dbAdmin.collection('password_resets').doc(tokenHash);
      const outcome = await dbAdmin.runTransaction(async tx => {
        const snap = await tx.get(tokenRef);
        const data: any = snap.exists ? snap.data() || {} : null;
        if (!data || data.used || Number(data.expiresAt || 0) < Date.now()) return null;
        tx.update(tokenRef, { used: true, usedAt: admin.firestore.FieldValue.serverTimestamp() });
        return data;
      });
      if (!outcome) return res.status(400).json({ success: false, error: 'ലിങ്ക് കാലാവധി കഴിഞ്ഞു അല്ലെങ്കിൽ മുമ്പ് ഉപയോഗിച്ചതാണ്. വീണ്ടും "Forgot password" ചെയ്യുക.' });

      let authUid = String(outcome.uid);
      try {
        await admin.auth().updateUser(authUid, { password: newPin });
      } catch (e: any) {
        if (e?.code !== 'auth/user-not-found') throw e;
        const byMobile = await admin.auth().getUserByEmail(`${outcome.mobile}@hcrs.society`);
        authUid = byMobile.uid;
        await admin.auth().updateUser(authUid, { password: newPin });
      }
      await dbAdmin.collection('users').doc(String(outcome.uid)).set({
        pin: newPin, mustChangePassword: false, pinResetRequested: false,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      membersMemoryCache = null;
      return res.json({ success: true, mobile: outcome.mobile });
    } catch (err: any) {
      console.error('[Reset PIN With Token] Error:', err?.message || err);
      return res.status(500).json({ success: false, error: 'പാസ്‌വേഡ് മാറ്റാൻ കഴിഞ്ഞില്ല. വീണ്ടും ശ്രമിക്കുക.' });
    }
  });

  // ---- MEMBER PROFILE RESOLVE (fixes "Renewal Required" when the login document is stale) ----
  // A member can have more than one users document for the same mobile (legacy/imported/offline copies).
  // Renewals are applied to the document the renewal lookup found, which may not be the login (uid) document.
  // This finds the best document for the caller's mobile via the Admin SDK and copies ONLY the
  // membership-validity fields onto the login document when the best one is valid and the login one is not.
  app.post(["/api/profile/resolve", "/profile/resolve"], async (req, res) => {
    try {
      const who = await getRequestIdentity(req);
      if (!who || !dbAdmin) return res.status(401).json({ error: 'Login required' });
      const ownRef = dbAdmin.collection('users').doc(who.uid);
      const ownSnap = await ownRef.get();
      if (!ownSnap.exists) return res.json({ success: true, changed: false, reason: 'own-doc-missing' });
      const own: any = ownSnap.data() || {};
      const emailMobile = String(who.mobile || '').replace(/\D/g, '').slice(-10);
      const ownMobile = String(own.mobile || '').replace(/\D/g, '').slice(-10);
      const mobile = /^\d{10}$/.test(emailMobile) ? emailMobile : ownMobile;
      if (!/^\d{10}$/.test(mobile) && (own.status === 'deleted' || own.deletedAt) && who.email) {
        // Google/e-mail login with no mobile on the record: match a genuine member by the same e-mail.
        try {
          const hits = new Map<string, any>();
          for (const f of ['email', 'contactEmail']) {
            const q = await dbAdmin.collection('users').where(f, '==', who.email).limit(10).get();
            q.docs.forEach((d: any) => { if (d.id !== who.uid) hits.set(d.id, d.data()); });
          }
          const good = Array.from(hits.entries()).map(([id, d]) => ({ id, d: d as any }))
            .filter(c => c.d.status !== 'deleted' && !c.d.deletedAt && c.d.role !== 'admin' && c.d.isAdmin !== true && String(c.d.membershipId || '').trim());
          if (good.length === 1) {
            const src = good[0].d; const copy: any = {};
            const skip = new Set(['uid', 'pin', 'role', 'isAdmin', 'deletedAt', 'deletedBy', 'deleted', 'id']);
            Object.keys(src).forEach(k => { if (!skip.has(k) && src[k] !== undefined) copy[k] = src[k]; });
            copy.deletedAt = admin.firestore.FieldValue.delete(); copy.deletedBy = admin.firestore.FieldValue.delete();
            copy.updatedAt = admin.firestore.FieldValue.serverTimestamp();
            await ownRef.set(copy, { merge: true });
            membersMemoryCache = null;
            return res.json({ success: true, changed: true, restored: true, source: good[0].id });
          }
        } catch { /* fall through */ }
      }
      if (!/^\d{10}$/.test(mobile)) return res.json({ success: true, changed: false, reason: `bad-mobile:${String(who.email || '').slice(0, 20)}|${String(own.mobile || '').slice(0, 15)}` });
      const toMs = (v: any) => { if (!v) return 0; const t = v.toDate ? v.toDate().getTime() : (v._seconds ? v._seconds * 1000 : (v.seconds ? v.seconds * 1000 : new Date(v).getTime())); return Number.isNaN(t) ? 0 : t; };
      const valid = (d: any) => d && d.status === 'active' && d.status !== 'deleted' && toMs(d.expiryDate) > Date.now();
      if (valid(own) && own.renewalPending !== true) return res.json({ success: true, changed: false });
      const snap = await dbAdmin.collection('users').where('mobile', 'in', [mobile, `+91${mobile}`, `91${mobile}`, `0${mobile}`]).limit(20).get();
      // The login document was deleted (e.g. an admin removed the duplicate), but the same person still
      // has a genuine, non-deleted record under this mobile: restore the login document from it.
      if (own.status === 'deleted' || own.deletedAt) {
        const found = new Map<string, any>();
        snap.docs.forEach((d: any) => found.set(d.id, d.data()));
        try {
          const num = await dbAdmin.collection('users').where('mobile', '==', Number(mobile)).limit(10).get();
          num.docs.forEach((d: any) => found.set(d.id, d.data()));
          const em = await dbAdmin.collection('users').where('email', '==', `${mobile}@hcrs.society`).limit(10).get();
          em.docs.forEach((d: any) => found.set(d.id, d.data()));
        } catch { /* optional extra lookups */ }
        found.delete(who.uid);
        const all = Array.from(found.entries()).map(([id, d]) => ({ id, d: d as any }));
        const genuine = all.filter(c => c.d.status !== 'deleted' && !c.d.deletedAt && c.d.role !== 'admin' && c.d.role !== 'operator' && c.d.isAdmin !== true
          && (String(c.d.membershipId || c.d.memberId || '').trim() || c.d.status === 'active')
          && String(c.d.name || c.d.fullName || '').trim().toLowerCase() !== 'member');
        if (genuine.length) {
          genuine.sort((a, b) => (valid(b.d) ? 1 : 0) - (valid(a.d) ? 1 : 0) || toMs(b.d.expiryDate) - toMs(a.d.expiryDate));
          const src = genuine[0].d;
          const copy: any = {};
          const skip = new Set(['uid', 'pin', 'role', 'isAdmin', 'deletedAt', 'deletedBy', 'deleted', 'id']);
          Object.keys(src).forEach(k => { if (!skip.has(k) && src[k] !== undefined) copy[k] = src[k]; });
          copy.mobile = mobile;
          copy.status = src.status === 'deleted' ? 'active' : (src.status || 'active');
          copy.renewalPending = src.renewalPending === true;
          copy.deletedAt = admin.firestore.FieldValue.delete();
          copy.deletedBy = admin.firestore.FieldValue.delete();
          copy.updatedAt = admin.firestore.FieldValue.serverTimestamp();
          await ownRef.set(copy, { merge: true });
          membersMemoryCache = null;
          console.log(`[Profile Resolve] Restored deleted login doc ${who.uid} from ${genuine[0].id}`);
          return res.json({ success: true, changed: true, restored: true, source: genuine[0].id });
        }
        console.warn(`[Profile Resolve] deleted login doc ${who.uid}: no genuine duplicate (found ${all.length}: ${all.map(c => `${c.id}:${c.d.status}`).join(',')})`);
        return res.json({ success: true, changed: false, restored: false, reason: `no-genuine-duplicate:${all.length}` });
      }
      const candidates = snap.docs.filter((d: any) => d.id !== who.uid).map((d: any) => ({ id: d.id, d: d.data() as any })).filter(c => valid(c.d) && c.d.role !== 'admin' && c.d.role !== 'operator');
      if (!candidates.length) {
        if (valid(own) && own.renewalPending === true) {
          await ownRef.set({ renewalPending: false }, { merge: true });
          return res.json({ success: true, changed: true, source: 'own-flag-cleared' });
        }
        return res.json({ success: true, changed: false, docs: snap.docs.length });
      }
      candidates.sort((a, b) => toMs(b.d.expiryDate) - toMs(a.d.expiryDate));
      const best = candidates[0].d;
      const sync: any = {};
      ['expiryDate', 'renewalDate', 'renewalApprovedAt', 'lastRenewalId', 'lastRenewalPaymentId', 'renewalReceiptNo', 'status', 'isPaid', 'isApproved', 'paymentStatus'].forEach(k => { if (best[k] !== undefined) sync[k] = best[k]; });
      sync.renewalPending = false;
      sync.updatedAt = admin.firestore.FieldValue.serverTimestamp();
      await ownRef.set(sync, { merge: true });
      membersMemoryCache = null;
      console.log(`[Profile Resolve] Synced renewal from ${candidates[0].id} to ${who.uid}`);
      return res.json({ success: true, changed: true, source: candidates[0].id });
    } catch (err: any) {
      console.error('[Profile Resolve] error:', err?.message || err);
      return res.status(500).json({ error: 'Could not resolve profile' });
    }
  });

  // ---- COMPANY CLAIM VERIFICATION (main admin + designated "claim verifier" staff members) ----
  // The company-verified figures are stored on the claim as `companyVerification` and are printed in
  // section 4 of the member's claim form, so the member downloads a form with the verified amounts.
  const getClaimStaff = async (req: any) => {
    const who = await getRequestIdentity(req);
    if (!who || !dbAdmin) return null;
    if (who.isMain) return who;
    if (/^cv\d{10}@hcrs\.society$/.test(who.email || '')) {
      try {
        const cv = await dbAdmin.collection('claimVerifiers').doc(who.email.slice(2, 12)).get();
        if (cv.exists && (cv.data() as any)?.uid === who.uid && (cv.data() as any)?.enabled !== false) return who;
      } catch { /* not staff */ }
      return null;
    }
    try {
      const snap = await dbAdmin.collection('users').doc(who.uid).get();
      const mine: any = snap.exists ? snap.data() || {} : {};
      if (mine.isClaimVerifier === true || mine.isAdmin === true || mine.role === 'admin') return who;
      // The designation is stored on every record of the verifier's mobile; the login record may be a different duplicate.
      const m10 = /^\d{10}$/.test(who.mobile || '') ? who.mobile : String(mine.mobile || '').replace(/\D/g, '').slice(-10);
      if (/^\d{10}$/.test(m10)) {
        const dup = await dbAdmin.collection('users').where('mobile', 'in', [m10, `+91${m10}`, `91${m10}`]).limit(20).get();
        if (dup.docs.some((d: any) => (d.data() as any)?.isClaimVerifier === true)) return who;
      }
    } catch { /* not staff */ }
    return null;
  };
  const cleanMoney = (v: any) => { const n = Number(String(v ?? '').replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? Math.round(n * 100) / 100 : null; };

  app.get(["/api/claim-verification/list", "/claim-verification/list"], async (req, res) => {
    try {
      const who = await getClaimStaff(req);
      if (!who) return res.status(403).json({ error: 'Claim verification access required' });
      const snap = await dbAdmin!.collection('claims').get();
      const data = snap.docs.map((d: any) => {
        const c: any = d.data() || {};
        return {
          id: d.id, name: c.userName || c.claimantName || c.name || '', relation: c.relation || 'Self',
          mobile: String(c.userMobile || '').replace(/\D/g, '').slice(-10), membershipId: c.membershipId || '',
          district: c.userDistrict || c.district || '', highrichId: c.highrichId || '',
          totalPaid: Number(c.totalPaid) || 0, totalReceived: Number(c.totalReceived) || 0,
          companyVerification: c.companyVerification || null
        };
      });
      return res.json({ success: true, isMain: who.isMain, data });
    } catch (err: any) {
      console.error('[Claim Verification] list error:', err?.message || err);
      return res.status(500).json({ error: 'Could not load claims' });
    }
  });

  app.post(["/api/claim-verification/save", "/claim-verification/save"], async (req, res) => {
    try {
      const who = await getClaimStaff(req);
      if (!who) return res.status(403).json({ error: 'Claim verification access required' });
      const claimId = String(req.body?.claimId || '').trim();
      if (!claimId) return res.status(400).json({ error: 'Claim is required' });
      const advance = cleanMoney(req.body?.advanceAmount);
      const received = cleanMoney(req.body?.returnReceived);
      if (advance === null || received === null || advance < 0 || received < 0) {
        return res.status(400).json({ error: 'Verified advance and return amounts are required.' });
      }
      const ref = dbAdmin!.collection('claims').doc(claimId);
      const snap = await ref.get();
      if (!snap.exists) return res.status(404).json({ error: 'Claim not found' });
      const verification = {
        advanceAmount: advance, returnReceived: received, finalNetBalance: Math.round((advance - received) * 100) / 100,
        bankRef: String(req.body?.bankRef || '').trim().slice(0, 80),
        officerName: String(req.body?.officerName || '').trim().slice(0, 80),
        auditDate: String(req.body?.auditDate || new Date().toISOString().slice(0, 10)).slice(0, 10),
        verifiedBy: who.uid, verifiedAt: new Date().toISOString()
      };
      await ref.set({ companyVerification: verification, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
      claimsMemoryCache = null;
      return res.json({ success: true, companyVerification: verification });
    } catch (err: any) {
      console.error('[Claim Verification] save error:', err?.message || err);
      return res.status(500).json({ error: 'Could not save verification' });
    }
  });

  // Main admin only (guarded by /api/admin/): designate / remove a member as claim verifier staff.
  app.post(["/api/admin/set-claim-verifier", "/admin/set-claim-verifier"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Database unavailable' });
      const mobile = cleanTenDigitMobile(req.body?.mobile);
      const enabled = req.body?.enabled !== false;
      if (!/^\d{10}$/.test(mobile)) return res.status(400).json({ error: 'ശരിയായ 10 അക്ക മൊബൈൽ നമ്പർ നൽകുക.' });
      const snap = await dbAdmin.collection('users').where('mobile', '==', mobile).limit(5).get();
      if (snap.empty) return res.status(404).json({ error: 'ഈ മൊബൈൽ നമ്പറിൽ അംഗത്തെ കണ്ടെത്തിയില്ല.' });
      await Promise.all(snap.docs.map((d: any) => d.ref.set({ isClaimVerifier: enabled }, { merge: true })));
      membersMemoryCache = null;
      return res.json({ success: true, mobile, enabled, name: (snap.docs[0].data() as any).name || '' });
    } catch (err: any) {
      console.error('[Claim Verifier] set error:', err?.message || err);
      return res.status(500).json({ error: 'Could not update claim verifier' });
    }
  });

  // Main admin only (/api/admin/ is guarded): read-only look at every claim and member record for one mobile.
  app.get(["/api/admin/claim-diagnose", "/admin/claim-diagnose"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Database unavailable' });
      const m = cleanTenDigitMobile(req.query.mobile);
      if (!/^\d{10}$/.test(m)) return res.status(400).json({ error: 'Enter a 10 digit mobile' });
      // Full scan on purpose: older records store the mobile in many shapes (spaces, +91, number type).
      const last10 = (v: any) => String(v ?? '').replace(/\D/g, '').slice(-10);
      const [allUsers, allClaims] = await Promise.all([dbAdmin.collection('users').get(), dbAdmin.collection('claims').get()]);
      const u1 = { docs: allUsers.docs.filter((d: any) => { const x: any = d.data() || {}; return [x.mobile, x.phone, x.adminMobile].some(v => last10(v) === m) || String(x.email || '').toLowerCase().startsWith(m); }) };
      const c1 = { docs: allClaims.docs.filter((d: any) => { const x: any = d.data() || {}; return [x.userMobile, x.individualMobile, x.primaryMobile, x.memberMobile, x.applicantMobile, x.mainMemberMobile].some(v => last10(v) === m); }) };
      const c2 = { docs: [] as any[] };
      const members = u1.docs.map((d: any) => { const x: any = d.data() || {}; return { uid: d.id, name: x.name || '', mobile: x.mobile ?? '', membershipId: x.membershipId || '', status: x.status || '', deleted: x.status === 'deleted' || !!x.deletedAt, expiry: x.expiryDate?.toDate ? x.expiryDate.toDate().toISOString().slice(0, 10) : '' }; });
      const memberUids = new Set(members.map((x: any) => x.uid));
      const seen = new Map<string, any>();
      [...c1.docs, ...c2.docs].forEach((d: any) => seen.set(d.id, d));
      allClaims.docs.forEach((d: any) => { if (memberUids.has((d.data() as any)?.uid)) seen.set(d.id, d); });
      const claims = Array.from(seen.values()).map((d: any) => { const x: any = d.data() || {}; return {
        id: d.id, relation: x.relation || '', uid: x.uid || '', ownerIsKnownMember: memberUids.has(x.uid), userMobile: x.userMobile ?? '',
        individualMobile: x.individualMobile ?? '', membershipId: x.membershipId || '', totalPaid: x.totalPaid ?? '', totalReceived: x.totalReceived ?? '',
        verified: !!x.companyVerification, created: x.createdAt?.toDate ? x.createdAt.toDate().toISOString().slice(0, 16) : '' }; });
      return res.json({ success: true, members, claims });
    } catch (err: any) {
      return res.status(500).json({ error: String(err?.message || 'diagnose failed').slice(0, 200) });
    }
  });

  // ONE MOBILE – ONE FORM. Members' forms are checked against everyone else's. Returns only which mobiles are taken
  // (never the other owner's name or details). The household's own forms are excluded.
  app.post(["/api/claims/mobile-check", "/claims/mobile-check"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Database unavailable' });
      const who = await getRequestIdentity(req);
      if (!who) return res.status(401).json({ error: 'Login required' });
      const last10 = (v: any) => String(v ?? '').replace(/\D/g, '').slice(-10);
      const mobiles = Array.from(new Set((Array.isArray(req.body?.mobiles) ? req.body.mobiles : []).map(last10).filter((m: string) => /^\d{10}$/.test(m)))).slice(0, 8) as string[];
      const ownMobile = who.mobile || who.aliasMobile || '';
      const taken: string[] = [];
      for (const m of mobiles) {
        const variants: any[] = [m, '+91' + m, '91' + m, '0' + m, Number(m)];
        const found = new Map<string, any>();
        for (const field of ['individualMobile', 'memberMobile']) {
          const snap = await dbAdmin.collection('claims').where(field, 'in', variants).limit(20).get();
          snap.docs.forEach((d: any) => found.set(d.id, d.data() || {}));
        }
        const other = Array.from(found.values()).some((c: any) => {
          const sameHousehold = c.uid === who.uid || (!!ownMobile && last10(c.userMobile) === ownMobile);
          return !sameHousehold;
        });
        if (other) taken.push(m);
      }
      return res.json({ success: true, taken });
    } catch (err: any) {
      return res.status(500).json({ error: String(err?.message || 'check failed').slice(0, 200) });
    }
  });

  // Admin: same mobile used on more than one person's form (read-only list, nothing is removed).
  app.get(["/api/admin/claim-mobile-conflicts", "/admin/claim-mobile-conflicts"], async (_req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Database unavailable' });
      const last10 = (v: any) => String(v ?? '').replace(/\D/g, '').slice(-10);
      const snap = await dbAdmin.collection('claims').get();
      const groups = new Map<string, any[]>();
      snap.docs.forEach((d: any) => {
        const x: any = d.data() || {};
        const m = last10(x.individualMobile || x.memberMobile || x.userMobile);
        if (m.length !== 10) return;
        (groups.get(m) || groups.set(m, []).get(m)!).push({
          id: d.id, relation: x.relation || 'Self', name: x.userName || x.name || '', token: x.tokenNo || x.serialNo || '',
          primary: last10(x.userMobile), district: x.userDistrict || x.district || '', uid: x.uid || ''
        });
      });
      const conflicts = Array.from(groups.entries()).filter(([, forms]) => forms.length > 1).map(([mobile, forms]) => ({ mobile, forms }));
      return res.json({ success: true, count: conflicts.length, conflicts: conflicts.slice(0, 500) });
    } catch (err: any) {
      return res.status(500).json({ error: String(err?.message || 'scan failed').slice(0, 200) });
    }
  });

  // Admin (main admin only): statement forms saved more than once for the same family slot (e.g. Submit tapped
  // again while the first save was running). GET lists the groups; POST archives the extra copies. Nothing is
  // hard-deleted: extras get status 'deleted' + deletedReason 'duplicate_submission' + duplicateOf, and every change
  // is written to claimAuditLog. Company-verified copies are never archived.
  const dupLast10 = (v: any) => String(v ?? '').replace(/\D/g, '').slice(-10);
  const dupSlotKey = (c: any) => {
    const rel = String(c?.relation || 'Self').trim(); const r = rel.toLowerCase();
    if (r === 'self') return 'self';
    if (['wife', 'husband', 'spouse'].includes(r)) return 'spouse';
    if (r === 'mother' || r === 'father') return r;
    if (['son', 'daughter', 'child', 'മകൻ', 'മകൾ', 'മക്കൾ', 'മകൻ/മകൾ'].includes(r)) {
      const g = (rel === 'Daughter' || rel === 'മകൾ' || /^(f|female)$/i.test(String(c?.gender || ''))) ? 'Daughter' : 'Son';
      return `child-${g}-${Number(c?.childSlot) === 2 ? 2 : 1}`;
    }
    return `other-${r}-${String(c?.userName || c?.name || '').trim().toLowerCase()}`;
  };
  const dupTime = (c: any) => { const v = c?.updatedAt || c?.submittedAt || c?.createdAt; if (!v) return 0; if (typeof v === 'object' && typeof v.seconds === 'number') return v.seconds * 1000; if (typeof v?.toDate === 'function') return v.toDate().getTime(); const t = new Date(v).getTime(); return Number.isFinite(t) ? t : 0; };
  const findClaimDuplicateGroups = async () => {
    const snap = await dbAdmin.collection('claims').get();
    const groups = new Map<string, any[]>();
    snap.docs.forEach((d: any) => {
      const x: any = d.data() || {};
      if (x.deletedAt || String(x.status || '').toLowerCase() === 'deleted' || x.recordType === 'janamail_submission') return;
      const owner = x.uid ? `u:${x.uid}` : (dupLast10(x.userMobile) ? `m:${dupLast10(x.userMobile)}` : '');
      if (!owner) return;
      const key = `${owner}|${dupSlotKey(x)}`;
      (groups.get(key) || groups.set(key, []).get(key)!).push({
        id: d.id, relation: x.relation || 'Self', childSlot: x.childSlot || null,
        name: x.userName || x.name || '', ownerName: x.mainMemberName || '', mobile: dupLast10(x.userMobile),
        individualMobile: dupLast10(x.individualMobile || x.memberMobile || ''),
        district: x.userDistrict || x.district || '', token: x.tokenNo || x.serialNo || '',
        totalPaid: Number(x.totalPaid) || 0, totalReceived: Number(x.totalReceived) || 0, totalPending: Number(x.totalPending) || 0,
        verified: !!x.companyVerification, time: dupTime(x)
      });
    });
    const out: any[] = [];
    groups.forEach((forms, key) => {
      if (forms.length < 2) return;
      forms.sort((a, b) => (Number(b.verified) - Number(a.verified)) || (b.time - a.time));
      const keep = forms[0];
      const same = (f: any) => f.totalPaid === keep.totalPaid && f.totalReceived === keep.totalReceived && String(f.name).trim().toLowerCase() === String(keep.name).trim().toLowerCase();
      out.push({ key, keepId: keep.id, identical: forms.every(same), forms: forms.map(f => ({ ...f, timeIso: f.time ? new Date(f.time).toISOString() : '' })) });
    });
    out.sort((a, b) => Number(b.identical) - Number(a.identical));
    return out;
  };
  app.get(["/api/admin/claim-duplicates", "/admin/claim-duplicates"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Database unavailable' });
      const who = await getRequestIdentity(req);
      if (!who || !who.isMain) return res.status(403).json({ error: 'Main admin access is required' });
      const groups = await findClaimDuplicateGroups();
      const extraForms = groups.reduce((n, g) => n + g.forms.length - 1, 0);
      return res.json({ success: true, groups: groups.length, extraForms, identicalGroups: groups.filter(g => g.identical).length, list: groups.slice(0, 1000) });
    } catch (err: any) {
      return res.status(500).json({ error: String(err?.message || 'scan failed').slice(0, 200) });
    }
  });
  app.post(["/api/admin/claim-duplicates-archive", "/admin/claim-duplicates-archive"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Database unavailable' });
      const who = await getRequestIdentity(req);
      if (!who || !who.isMain) return res.status(403).json({ error: 'Main admin access is required' });
      const mode = String(req.body?.mode || '');
      const onlyKey = String(req.body?.key || '');
      const keepOverride = String(req.body?.keepId || '');
      const groups = await findClaimDuplicateGroups();
      let targets = groups;
      if (mode === 'group') targets = groups.filter(g => g.key === onlyKey);
      else if (mode === 'all_identical') targets = groups.filter(g => g.identical);
      else return res.status(400).json({ error: 'Invalid mode' });
      if (!targets.length) return res.status(404).json({ error: 'Nothing to archive (list may have changed – scan again)' });
      let archived = 0; const skipped: string[] = [];
      let batch = dbAdmin.batch(); let ops = 0;
      const nowIso = new Date().toISOString();
      for (const g of targets) {
        const keepId = (mode === 'group' && keepOverride && g.forms.some((f: any) => f.id === keepOverride)) ? keepOverride : g.keepId;
        for (const f of g.forms) {
          if (f.id === keepId) continue;
          if (f.verified) { skipped.push(f.id); continue; }
          batch.update(dbAdmin.collection('claims').doc(f.id), {
            status: 'deleted', deletedAt: nowIso, deletedReason: 'duplicate_submission', duplicateOf: keepId,
            deletedBy: who.email || who.uid, updatedAt: nowIso
          });
          batch.set(dbAdmin.collection('claimAuditLog').doc(), {
            action: 'claim_duplicate_archived', claimId: f.id, keptClaimId: keepId, relation: f.relation,
            oldValue: { totalPaid: f.totalPaid, totalReceived: f.totalReceived, totalPending: f.totalPending, name: f.name },
            adminUid: who.uid, adminEmail: who.email || '', at: admin.firestore.FieldValue.serverTimestamp(), atIso: nowIso
          });
          ops += 2; archived++;
          if (ops >= 400) { await batch.commit(); batch = dbAdmin.batch(); ops = 0; }
        }
      }
      if (ops) await batch.commit();
      return res.json({ success: true, archived, skippedVerified: skipped.length });
    } catch (err: any) {
      return res.status(500).json({ error: String(err?.message || 'archive failed').slice(0, 200) });
    }
  });

  // Admin (main admin only – /api/admin/* is guarded by createMainAdminGuard): correct the OWN mobile of a family
  // member's statement form, for the "same mobile on more than one form" list. Nothing is deleted. Every change is
  // written to the append-only claimAuditLog collection (old value, new value, admin uid, time).
  // Self forms are not changed here: the main member's mobile is the login/household key – change it in the member profile.
  app.post(["/api/admin/claim-mobile-update", "/admin/claim-mobile-update"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Database unavailable' });
      const who = await getRequestIdentity(req);
      if (!who || !who.isMain) return res.status(403).json({ error: 'Main admin access is required' });
      const claimId = String(req.body?.claimId || '').trim();
      let digits = String(req.body?.mobile ?? '').replace(/\D/g, '');
      if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
      if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
      if (!claimId || claimId.includes('/')) return res.status(400).json({ error: 'Invalid form id' });
      if (!/^\d{10}$/.test(digits)) return res.status(400).json({ error: 'Enter a 10 digit mobile' });
      const ref = dbAdmin.collection('claims').doc(claimId);
      const snap = await ref.get();
      if (!snap.exists) return res.status(404).json({ error: 'Form not found' });
      const x: any = snap.data() || {};
      const rel = String(x.relation || 'Self');
      if (!x.relation || rel === 'Self' || rel === 'self') return res.status(400).json({ error: 'Self form: change the mobile in the member profile instead.' });
      const last10 = (v: any) => String(v ?? '').replace(/\D/g, '').slice(-10);
      const oldValue = last10(x.individualMobile || x.memberMobile || '');
      if (oldValue === digits) return res.status(400).json({ error: 'Same as the current mobile' });
      // ONE MOBILE – ONE FORM: reject if any other form already uses this mobile (own mobile or main member mobile).
      const all = await dbAdmin.collection('claims').get();
      const clash = all.docs.find((d: any) => {
        if (d.id === claimId) return false;
        const c: any = d.data() || {};
        if (c.deletedAt || c.status === 'deleted') return false;
        return [c.individualMobile, c.memberMobile, c.userMobile].some(v => last10(v) === digits);
      });
      if (clash) return res.status(409).json({ error: 'This mobile is already used on another form' });
      const relField = ['Wife', 'Husband', 'Spouse'].includes(rel) ? 'spouseMobile' : ['Mother', 'Father', 'Parent'].includes(rel) ? 'parentMobile' : 'childMobile';
      const batch = dbAdmin.batch();
      batch.update(ref, { individualMobile: digits, memberMobile: digits, [relField]: digits, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      batch.set(dbAdmin.collection('claimAuditLog').doc(), {
        action: 'claim_mobile_correction', claimId, relation: rel, field: 'individualMobile',
        oldValue, newValue: digits, adminUid: who.uid, adminEmail: who.email || '',
        at: admin.firestore.FieldValue.serverTimestamp(), atIso: new Date().toISOString()
      });
      await batch.commit();
      return res.json({ success: true, claimId, oldValue, newValue: digits });
    } catch (err: any) {
      return res.status(500).json({ error: String(err?.message || 'update failed').slice(0, 200) });
    }
  });

  // Admin: statement forms whose district / mandalam can't be recognised (read-only, nothing is changed).
  app.get(["/api/admin/claim-geo-issues", "/admin/claim-geo-issues"], async (_req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Database unavailable' });
      const snap = await dbAdmin.collection('claims').get();
      const issues: any[] = [];
      snap.docs.forEach((d: any) => {
        const x: any = d.data() || {};
        if (x.deletedAt || x.status === 'deleted') return;
        const dist = x.userDistrict || x.district || '';
        const cons = x.userConstituency || x.constituency || x.assemblyConstituency || '';
        const bad = geoNeedsFix(dist, cons);
        if (!bad.district && !bad.constituency) return;
        issues.push({
          id: d.id, relation: x.relation || 'Self', name: x.userName || x.name || '', mobile: String(x.individualMobile || x.userMobile || '').replace(/\D/g, '').slice(-10),
          token: x.tokenNo || x.serialNo || '', district: dist, constituency: cons,
          suggestedDistrict: normalizeDistrict(dist) || districtOfConstituency(cons) || '', suggestedConstituency: normalizeConstituency(cons, dist) || '',
          badDistrict: bad.district, badConstituency: bad.constituency
        });
      });
      return res.json({ success: true, count: issues.length, issues: issues.slice(0, 1000) });
    } catch (err: any) {
      return res.status(500).json({ error: String(err?.message || 'scan failed').slice(0, 200) });
    }
  });

  // ---- ONE PERMANENT LOGIN PER MOBILE ----
  // Public: verifies the PIN against the member record, then makes sure the single primary Auth account
  // <mobile>@hcrs.society exists with that PIN as password. The client then signs in with it (no extra accounts).
  const healAttempts = new Map<string, { n: number; reset: number }>();
  app.post(["/api/auth/member-login-heal", "/auth/member-login-heal"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Database unavailable' });
      const mobile = cleanTenDigitMobile(req.body?.mobile);
      const pin = String(req.body?.pin || '').trim();
      if (!/^\d{10}$/.test(mobile) || pin.length < 6) return res.status(400).json({ error: 'Invalid request' });
      const nowMs = Date.now();
      const rec = healAttempts.get(mobile);
      if (rec && rec.reset > nowMs && rec.n >= 10) return res.status(429).json({ error: 'Too many attempts. Try later.' });
      if (!rec || rec.reset <= nowMs) healAttempts.set(mobile, { n: 1, reset: nowMs + 10 * 60 * 1000 });
      else rec.n += 1;
      const snap = await dbAdmin.collection('users').where('mobile', 'in', [mobile, `+91${mobile}`, `91${mobile}`]).limit(20).get();
      const ok = snap.docs.some((d: any) => { const x: any = d.data() || {}; return x.status !== 'deleted' && !x.deletedAt && String(x.pin ?? '').trim() === pin; });
      if (!ok) return res.status(401).json({ error: 'PIN mismatch' });
      const email = `${mobile}@hcrs.society`;
      try {
        const u = await admin.auth().getUserByEmail(email);
        await admin.auth().updateUser(u.uid, { password: pin });
      } catch (e: any) {
        if (e?.code === 'auth/user-not-found') await admin.auth().createUser({ email, password: pin });
        else throw e;
      }
      healAttempts.delete(mobile);
      return res.json({ success: true });
    } catch (err: any) {
      console.error('[member-login-heal] error:', err?.message || err);
      return res.status(500).json({ error: 'Login heal failed' });
    }
  });

  const EXTRA_LOGIN_RE = /^(\d{10})_(?:auth_[a-z0-9]+|v\d|p\d+)@hcrs\.society$/;
  const listExtraLogins = async () => {
    const out: any[] = [];
    let token: string | undefined;
    do {
      const page = await admin.auth().listUsers(1000, token);
      page.users.forEach((u: any) => {
        const m = String(u.email || '').toLowerCase().match(EXTRA_LOGIN_RE);
        if (m) out.push({ uid: u.uid, email: u.email, mobile: m[1], created: u.metadata?.creationTime || '', lastSignIn: u.metadata?.lastSignInTime || '' });
      });
      token = page.pageToken;
    } while (token);
    return out;
  };
  app.get(["/api/admin/extra-logins", "/admin/extra-logins"], async (_req, res) => {
    try { const list = await listExtraLogins(); return res.json({ success: true, count: list.length, accounts: list.slice(0, 300) }); }
    catch (err: any) { return res.status(500).json({ error: String(err?.message || 'scan failed').slice(0, 200) }); }
  });
  // Deletes ONLY the extra Auth logins (never the member records). Placeholder profile docs on those uids are removed too.
  app.post(["/api/admin/delete-extra-logins", "/admin/delete-extra-logins"], async (_req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Database unavailable' });
      const list = await listExtraLogins();
      let authDeleted = 0, docsDeleted = 0;
      for (let i = 0; i < list.length; i += 100) {
        const chunk = list.slice(i, i + 100);
        const r = await admin.auth().deleteUsers(chunk.map((a: any) => a.uid));
        authDeleted += r.successCount;
        for (const a of chunk) {
          try {
            const ref = dbAdmin.collection('users').doc(a.uid);
            const d = await ref.get();
            const x: any = d.exists ? d.data() || {} : null;
            if (x && !String(x.membershipId || '').trim() && x.isPaid !== true && x.status !== 'active') { await ref.delete(); docsDeleted++; }
          } catch { /* keep doc */ }
        }
      }
      membersMemoryCache = null;
      return res.json({ success: true, authDeleted, docsDeleted });
    } catch (err: any) {
      return res.status(500).json({ error: String(err?.message || 'delete failed').slice(0, 200) });
    }
  });

  // ---- DEDICATED CLAIM VERIFIER LOGINS (main admin creates: mobile + password; they only see the verification page) ----
  // Login identity is cv<mobile>@hcrs.society. There is NO users document and NO member record for it, so it can never
  // create duplicates, appear in member lists, or reach any other part of the console.
  app.get(["/api/admin/claim-verifier-accounts", "/admin/claim-verifier-accounts"], async (_req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Database unavailable' });
      const snap = await dbAdmin.collection('claimVerifiers').get();
      return res.json({ success: true, accounts: snap.docs.map((d: any) => { const x: any = d.data() || {}; return { mobile: d.id, name: String(x.name || ''), enabled: x.enabled !== false }; }) });
    } catch (err: any) {
      return res.status(500).json({ error: 'Could not load verifier logins' });
    }
  });

  app.post(["/api/admin/set-claim-verifier-account", "/admin/set-claim-verifier-account"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Database unavailable' });
      const mobile = cleanTenDigitMobile(req.body?.mobile);
      const password = String(req.body?.password || '');
      const name = String(req.body?.name || '').trim().slice(0, 80);
      if (!/^\d{10}$/.test(mobile)) return res.status(400).json({ error: 'ശരിയായ 10 അക്ക മൊബൈൽ നമ്പർ നൽകുക.' });
      if (password.length < 6) return res.status(400).json({ error: 'പാസ്‌വേഡ് കുറഞ്ഞത് 6 അക്ഷരം വേണം.' });
      const email = `cv${mobile}@hcrs.society`;
      let authUser: any = null;
      try { authUser = await admin.auth().getUserByEmail(email); } catch (e: any) { if (e?.code !== 'auth/user-not-found') throw e; }
      if (authUser) await admin.auth().updateUser(authUser.uid, { password, displayName: name || 'Claim Verifier', disabled: false });
      else authUser = await admin.auth().createUser({ email, password, displayName: name || 'Claim Verifier' });
      await dbAdmin.collection('claimVerifiers').doc(mobile).set({
        mobile, name, email, uid: authUser.uid, enabled: true, updatedAt: admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      return res.json({ success: true, mobile });
    } catch (err: any) {
      console.error('[Claim Verifier Account] set error:', err?.message || err);
      return res.status(500).json({ error: 'വെരിഫയർ ലോഗിൻ സേവ് ചെയ്യാൻ കഴിഞ്ഞില്ല.' });
    }
  });

  app.post(["/api/admin/remove-claim-verifier-account", "/admin/remove-claim-verifier-account"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Database unavailable' });
      const mobile = cleanTenDigitMobile(req.body?.mobile);
      if (!/^\d{10}$/.test(mobile)) return res.status(400).json({ error: 'Invalid mobile' });
      try { const u = await admin.auth().getUserByEmail(`cv${mobile}@hcrs.society`); await admin.auth().deleteUser(u.uid); } catch (e: any) { if (e?.code !== 'auth/user-not-found') throw e; }
      await dbAdmin.collection('claimVerifiers').doc(mobile).delete();
      return res.json({ success: true });
    } catch (err: any) {
      return res.status(500).json({ error: 'Could not remove verifier login' });
    }
  });

  // ---- DISTRICT ADMIN CREDENTIALS (main admin only: /api/admin/* is guarded by createMainAdminGuard) ----
  // A district admin signs in with their MOBILE NUMBER + password. Behind the scenes the Firebase login is
  // hcrs<district>@hcrs.society (the identity the rules and the console already recognise); the profile
  // document carries the mobile number so that mobile login resolves to that account.
  const districtAdminEmail = (code: string) => `hcrs${DISTRICT_SLUGS[code]}@hcrs.society`;

  app.get(["/api/admin/district-admins", "/admin/district-admins"], async (_req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Database unavailable' });
      const snap = await dbAdmin.collection('districtAdmins').get();
      const result: Record<string, { mobile: string; name: string } | null> = {};
      DISTRICTS.forEach(d => { result[d.code] = null; });
      snap.docs.forEach(d => { const x: any = d.data() || {}; if (result[d.id] !== undefined) result[d.id] = { mobile: String(x.mobile || ''), name: String(x.name || '') }; });
      return res.json({ success: true, admins: result });
    } catch (err: any) {
      console.error('[District Admins] list error:', err?.message || err);
      return res.status(500).json({ error: 'Could not load district admins' });
    }
  });

  // The assignment lives in districtAdmins/{district}; it is NOT a member record, so the same mobile
  // may be a member and an admin of several districts without creating a second membership entry.
  app.post(["/api/admin/set-district-admin", "/admin/set-district-admin"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: 'Database unavailable' });
      const code = String(req.body?.district || '').toUpperCase();
      const district = DISTRICTS.find(d => d.code === code);
      const mobile = cleanTenDigitMobile(req.body?.mobile);
      const password = String(req.body?.password || '');
      const adminName = String(req.body?.name || '').trim().slice(0, 80);
      if (!district) return res.status(400).json({ error: 'ജില്ല ശരിയല്ല. (Invalid district)' });
      if (!/^\d{10}$/.test(mobile)) return res.status(400).json({ error: 'ശരിയായ 10 അക്ക മൊബൈൽ നമ്പർ നൽകുക.' });
      if (password.length < 6) return res.status(400).json({ error: 'പാസ്‌വേഡ് കുറഞ്ഞത് 6 അക്ഷരം വേണം.' });

      const email = districtAdminEmail(code);
      const displayName = adminName || `${district.name} District Admin`;
      let authUser: any = null;
      try { authUser = await admin.auth().getUserByEmail(email); } catch (e: any) { if (e?.code !== 'auth/user-not-found') throw e; }
      if (authUser) await admin.auth().updateUser(authUser.uid, { password, displayName });
      else authUser = await admin.auth().createUser({ email, password, displayName });

      // Console profile for the district login. Deliberately has NO `mobile` field so it never
      // matches member lookups, duplicate checks or member counts.
      await dbAdmin.collection('users').doc(authUser.uid).set({
        uid: authUser.uid, name: displayName, email, adminMobile: mobile,
        role: 'operator', district: code, state: 'Kerala',
        status: 'active', isApproved: true, isPaid: false, isAdmin: false,
        membership_type: 'DISTRICT_ADMIN', mustCompleteProfile: false, profileCompleted: true,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      await dbAdmin.collection('districtAdmins').doc(code).set({
        district: code, mobile, name: displayName, email, uid: authUser.uid,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      membersMemoryCache = null;
      return res.json({ success: true, district: code, mobile });
    } catch (err: any) {
      console.error('[District Admins] set error:', err?.message || err);
      return res.status(500).json({ error: 'ജില്ലാ അഡ്മിൻ ലോഗിൻ സേവ് ചെയ്യാൻ കഴിഞ്ഞില്ല.' });
    }
  });

  // Public: which login account does this mobile use for this district's admin link?
  // Returns only the synthetic login email; Firebase still validates the password.
  app.post(["/api/auth/district-admin-login", "/auth/district-admin-login"], async (req, res) => {
    try {
      if (!dbAdmin) return res.json({ found: false });
      const code = String(req.body?.district || '').toUpperCase();
      const mobile = cleanTenDigitMobile(req.body?.mobile);
      if (!DISTRICTS.some(d => d.code === code) || !/^\d{10}$/.test(mobile)) return res.json({ found: false });
      const snap = await dbAdmin.collection('districtAdmins').doc(code).get();
      const x: any = snap.exists ? snap.data() || {} : {};
      if (x.mobile === mobile && x.email) return res.json({ found: true, email: String(x.email) });
      return res.json({ found: false });
    } catch (err: any) {
      return res.json({ found: false });
    }
  });

  app.post(["/api/razorpay/create-order", "/razorpay/create-order"], async (req, res) => {
    try {
      const { paymentType, amount: clientAmount, memberId, mobile } = req.body;

      // 1. Strict Payment Type & Amount Validation
      let expectedAmountINR = 0;
      let expectedAmountPaise = 0;

      if (paymentType === 'registration') {
        expectedAmountINR = 200;
        expectedAmountPaise = 20000; // 200 INR in paise
      } else if (paymentType === 'renewal') {
        expectedAmountINR = 100;
        expectedAmountPaise = 10000; // 100 INR in paise
      } else {
        return res.status(400).json({
          error: "Invalid paymentType. Must be 'registration' (₹200) or 'renewal' (₹100)."
        });
      }

      // Security check: Reject if client passed an explicit amount that differs from fixed business rules
      if (clientAmount !== undefined && Number(clientAmount) !== expectedAmountINR && Number(clientAmount) !== expectedAmountPaise) {
        return res.status(400).json({
          error: `Security Violation: Payment amount cannot be customized. Registration is ₹200 and Renewal is ₹100.`
        });
      }

      const receiptNumber = `RCP-${paymentType.toUpperCase().slice(0,3)}-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 899)}`;
      const { keyId, keySecret } = getRazorpayCredentials();

      if (!keyId || !keySecret) {
        return res.status(400).json({
          error: `Razorpay Credentials Error: Server missing environment variables. (RAZORPAY_KEY_ID: ${keyId ? 'PRESENT' : 'MISSING'}, RAZORPAY_KEY_SECRET: ${keySecret ? 'PRESENT' : 'MISSING'}). Please set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in server environment.`
        });
      }

      const authHeader = "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");

      const rzpResponse = await fetch("https://api.razorpay.com/v1/orders", {
        method: "POST",
        headers: {
          "Authorization": authHeader,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          amount: expectedAmountPaise,
          currency: "INR",
          receipt: receiptNumber,
          notes: {
            paymentType,
            fixedAmountINR: String(expectedAmountINR),
            memberId: memberId || "",
            mobile: mobile || ""
          }
        })
      });

      const rzpData = await rzpResponse.json().catch(() => ({}));

      if (!rzpResponse.ok) {
        console.error("Razorpay Order Creation API Error:", rzpResponse.status, rzpData);
        const rzpErrDetail = rzpData?.error?.description || rzpData?.error?.reason || rzpData?.error?.code || rzpData?.message || JSON.stringify(rzpData);
        return res.status(rzpResponse.status || 400).json({
          error: `Razorpay Order Error (${rzpResponse.status}): ${rzpErrDetail}`
        });
      }

      return res.json({
        success: true,
        orderId: rzpData.id,
        amount: expectedAmountINR,
        amountInPaise: expectedAmountPaise,
        currency: "INR",
        receiptNumber,
        keyId: keyId,
        paymentType,
        isDemo: false
      });
    } catch (err: any) {
      console.error("Razorpay server order creation exception:", err);
      const rzpErrorMsg = err?.error?.description || err?.description || err?.message || String(err);
      return res.status(500).json({
        error: `Razorpay Order Exception: ${rzpErrorMsg}`
      });
    }
  });

  app.post(["/api/razorpay/verify-payment", "/razorpay/verify-payment"], async (req, res) => {
    try {
      const {
        razorpay_order_id,
        razorpay_payment_id,
        razorpay_signature,
        paymentType,
        memberId,
        name,
        mobile,
        registrationData,
        receiptNumber: clientReceipt
      } = req.body;

      if (!paymentType || !['registration', 'renewal'].includes(paymentType)) {
        return res.status(400).json({ error: "Invalid paymentType." });
      }

      if (!razorpay_order_id || !razorpay_payment_id) {
        return res.status(400).json({ error: "Missing required Razorpay payment verification parameters." });
      }

      const expectedAmountINR = paymentType === 'registration' ? 200 : 100;
      const expectedAmountPaise = expectedAmountINR * 100;

      const { keyId, keySecret } = getRazorpayCredentials();

      const hasRealKeys = (keyId.startsWith("rzp_test_") || keyId.startsWith("rzp_live_")) &&
                          keySecret.length >= 8 &&
                          keySecret !== "VITE_RAZORPAY_KEY_ID";

      if (!hasRealKeys) {
        return res.status(503).json({
          error: "Razorpay payment verification is unavailable because server credentials are not configured."
        });
      }

      if (!razorpay_signature || razorpay_signature === 'demo_signature') {
        return res.status(400).json({
          error: "Security Violation: A valid Razorpay payment signature is required."
        });
      }

      let payment: any = null;

      // Every successful response must be backed by Razorpay signature and API verification.
      {
        const expectedSignature = crypto
          .createHmac("sha256", keySecret)
          .update(`${razorpay_order_id}|${razorpay_payment_id}`)
          .digest("hex");

        const sigBuffer = Buffer.from(razorpay_signature);
        const expBuffer = Buffer.from(expectedSignature);

        if (sigBuffer.length !== expBuffer.length || !crypto.timingSafeEqual(sigBuffer, expBuffer)) {
          console.error("Razorpay Signature Mismatch Failure!");
          return res.status(400).json({
            error: "Security Violation: Razorpay payment signature verification failed."
          });
        }

        const razorpayInstance = new Razorpay({
          key_id: keyId,
          key_secret: keySecret
        });

        payment = await razorpayInstance.payments.fetch(razorpay_payment_id);
        if (!payment) {
          return res.status(400).json({
            error: "Payment Verification Failure: Payment record not found on Razorpay server."
          });
        }

        if (payment.order_id !== razorpay_order_id) {
          return res.status(400).json({
            error: `Security Failure: Payment order mismatch. Expected ${razorpay_order_id}, got ${payment.order_id}`
          });
        }

        if (Number(payment.amount) !== expectedAmountPaise) {
          return res.status(400).json({
            error: `Security Failure: Payment amount mismatch. Expected ₹${expectedAmountINR} (${expectedAmountPaise} paise), got ${payment.amount} paise.`
          });
        }

        if (payment.status === 'authorized') {
          try {
            await razorpayInstance.payments.capture(razorpay_payment_id, expectedAmountPaise, 'INR');
          } catch (capErr: any) {
            console.warn("Razorpay auto-capture notice:", capErr.message);
          }
          // Re-read the payment: an authorized-but-uncaptured payment is NOT money received
          // (the bank releases it back to the payer). Never continue on the stale status.
          try {
            payment = await razorpayInstance.payments.fetch(razorpay_payment_id);
          } catch (refetchErr: any) {
            console.warn("Razorpay post-capture re-fetch notice:", refetchErr.message);
          }
        }

        // Membership is issued ONLY for a payment Razorpay reports as captured.
        if (!payment || payment.status !== 'captured') {
          return res.status(400).json({
            error: `Payment Verification Failure: Payment status is '${payment?.status || 'unknown'}'. Payment is not captured, so no membership was issued. If money was debited it will be returned by the bank automatically.`
          });
        }
      }

      const paymentTimeISO = new Date().toISOString();
      const finalReceiptNumber = clientReceipt || `RCP-${paymentType.toUpperCase().slice(0,3)}-${Date.now().toString().slice(-6)}`;
      const statusResult = 'Active';

      // 4. Record Verified Payment in Firestore and Activate Member
      let isAlreadyProcessed = false;

      if (!dbAdmin) {
        return res.status(503).json({
          error: "Payment was verified, but membership persistence is unavailable. Please contact support before retrying."
        });
      }

      {
        try {
          const cleanMemberMobile = (value: any) => String(value || '').replace(/\D/g, '').slice(-10);
          let resolvedMemberId = String(memberId || registrationData?.uid || '').trim();
          let resolvedMemberData: any = {};
          if (resolvedMemberId) {
            const memberSnapshot = await dbAdmin.collection('users').doc(resolvedMemberId).get();
            if (memberSnapshot.exists) resolvedMemberData = memberSnapshot.data() || {};
          }

          // Renewal must resolve to the real registered member, not a login/auth
          // placeholder document that happens to share the same mobile number.
          if (paymentType === 'renewal' && !String(resolvedMemberData.membershipId || resolvedMemberData.memberId || '').trim()) {
            const requestedMemberId = String(memberId || '').trim();
            const requestedMobile = cleanMemberMobile(mobile || registrationData?.mobile);
            const usersSnapshot = await dbAdmin.collection('users').get();
            const candidates: any[] = usersSnapshot.docs.map((d: any) => {
              const data: any = d.data() || {};
              // Legacy/admin-imported records may carry a stale uid field.
              // Firestore's document ID must remain authoritative so a captured
              // renewal is applied to the member document that was resolved.
              return { ...data, uid: d.id };
            });
            const resolved = candidates.find(candidate => String(candidate.membershipId || candidate.memberId || '') === requestedMemberId)
              || candidates.find(candidate => requestedMobile && cleanMemberMobile(candidate.mobile) === requestedMobile && String(candidate.membershipId || candidate.memberId || '').trim());
            if (resolved) {
              resolvedMemberId = resolved.uid;
              resolvedMemberData = resolved;
            }
          }

          if (paymentType === 'renewal' && !String(resolvedMemberData.membershipId || resolvedMemberData.memberId || '').trim()) {
            await dbAdmin.collection('payments').doc(razorpay_payment_id).set({
              paymentId: razorpay_payment_id,
              orderId: razorpay_order_id,
              amount: expectedAmountINR,
              currency: 'INR',
              paymentType,
              memberId: resolvedMemberId,
              name: name || '',
              mobile: cleanMemberMobile(mobile),
              status: 'CAPTURED_MEMBER_UNRESOLVED',
              paymentStatus: 'VERIFICATION_PENDING',
              paymentDate: paymentTimeISO.split('T')[0],
              paymentTime: paymentTimeISO,
              verifiedAt: admin.firestore.FieldValue.serverTimestamp(),
              method: payment?.method || 'Razorpay'
            }, { merge: true });
            return res.status(503).json({
              error: 'Payment was captured, but the registered member could not be safely resolved. Do not pay again; contact Admin for verification.'
            });
          }

          if (paymentType === 'registration') {
            const preparedUid = String(registrationData?.uid || memberId || '').trim();
            if (!preparedUid) {
              await dbAdmin.collection('payments').doc(razorpay_payment_id).set({
                paymentId: razorpay_payment_id, orderId: razorpay_order_id, amount: 200,
                currency: 'INR', paymentType: 'registration', memberId: '',
                name: name || '', mobile: cleanMemberMobile(mobile),
                status: 'CAPTURED_REGISTRATION_UNRESOLVED', paymentStatus: 'REGISTRATION_PROFILE_REQUIRED',
                paymentDate: paymentTimeISO.split('T')[0], paymentTime: paymentTimeISO,
                verifiedAt: admin.firestore.FieldValue.serverTimestamp(), method: payment?.method || 'Razorpay'
              }, { merge: true });
              return res.status(503).json({
                error: 'Payment was captured, but the registration profile checkpoint is missing. Do not pay again; reopen Registration with the same mobile to recover this payment.'
              });
            }
            // The captured payment must belong to THIS registration: its order notes
            // carry the mobile it was created for.
            const attemptSnapForPayment = await dbAdmin.collection('registration_attempts').doc(preparedUid).get();
            const attemptMobileForPayment = cleanTenDigitMobile(((attemptSnapForPayment.data() || {}) as any).profile?.mobile);
            const paymentNoteMobile = cleanTenDigitMobile(payment?.notes?.mobile);
            if (!/^\d{10}$/.test(attemptMobileForPayment) || (paymentNoteMobile && paymentNoteMobile !== attemptMobileForPayment)) {
              return res.status(403).json({
                error: 'This payment does not match the registration being completed. No membership was issued. Contact Admin before paying again.'
              });
            }
            const paymentCapturedAt = payment?.created_at ? new Date(Number(payment.created_at) * 1000) : new Date();
            const capturedAt = Number.isNaN(paymentCapturedAt.getTime()) ? new Date() : paymentCapturedAt;
            const finalized = await finalizePreparedRegistration({
              uid: preparedUid, paymentId: razorpay_payment_id, orderId: razorpay_order_id,
              capturedAt, receiptNo: finalReceiptNumber, method: payment?.method || 'Razorpay',
              source: 'payment-verification'
            });
            return res.json({
              success: true, verified: true, alreadyProcessed: finalized.alreadyFinalized,
              paymentDetails: {
                paymentAmount: 200, paymentId: razorpay_payment_id, orderId: razorpay_order_id,
                transactionId: razorpay_payment_id, paymentTime: capturedAt.toISOString(),
                paymentMethod: 'Razorpay', paymentStatus: 'Active', receiptNumber: finalReceiptNumber,
                memberId: preparedUid, membershipId: finalized.membershipId
              }
            });
          }

          const existingPayDoc = await dbAdmin.collection('payments').doc(razorpay_payment_id).get();
          const paymentRecordAlreadySaved = existingPayDoc.exists && existingPayDoc.data()?.status === 'SUCCESS';
          if (!paymentRecordAlreadySaved) {
            await dbAdmin.collection('payments').doc(razorpay_payment_id).set({
              paymentId: razorpay_payment_id,
              orderId: razorpay_order_id,
              amount: expectedAmountINR,
              currency: 'INR',
              paymentType,
              memberId: resolvedMemberId,
              membershipId: resolvedMemberData.membershipId || registrationData?.membershipId || '',
              name: resolvedMemberData.name || registrationData?.name || name || '',
              mobile: resolvedMemberData.mobile || registrationData?.mobile || mobile || '',
              status: 'SUCCESS',
              paymentStatus: 'PAYMENT_VERIFIED',
              paymentDate: paymentTimeISO.split('T')[0],
              paymentTime: paymentTimeISO,
              verifiedAt: admin.firestore.FieldValue.serverTimestamp(),
              method: payment?.method || 'Razorpay'
            }, { merge: true });
          }

          // A SUCCESS payment document alone does not prove that the member update
          // completed. The member transaction marker is the idempotency source of truth.
          const memberRefForCheck = resolvedMemberId
            ? dbAdmin.collection('users').doc(resolvedMemberId)
            : null;
          const memberForCheck = memberRefForCheck ? await memberRefForCheck.get() : null;
          const memberForCheckData:any = memberForCheck?.exists ? memberForCheck.data() || {} : {};
          const memberAlreadyProcessed = memberHasAppliedPayment(memberForCheckData, razorpay_payment_id);

          // A member/payment marker is not enough to call the workflow complete.
          // A previous attempt can update the member successfully and then fail while
          // writing the receipt. On retry, detect that partial state and repair the
          // missing receipt instead of incorrectly returning alreadyProcessed=true.
          let receiptAlreadySaved = false;
          if (memberRefForCheck) {
            const receiptsRef = memberRefForCheck.collection('receipts');
            const deterministicReceipt = await receiptsRef.doc(getRazorpayReceiptDocumentId(razorpay_payment_id)).get();
            if (deterministicReceipt.exists) {
              receiptAlreadySaved = true;
            } else {
              const [paymentReceipt, transactionReceipt] = await Promise.all([
                receiptsRef.where('paymentId', '==', razorpay_payment_id).limit(1).get(),
                receiptsRef.where('transactionId', '==', razorpay_payment_id).limit(1).get()
              ]);
              receiptAlreadySaved = !paymentReceipt.empty || !transactionReceipt.empty;
            }
          }
          const persistencePlan = getPaymentPersistencePlan({
            paymentSaved: paymentRecordAlreadySaved,
            memberApplied: memberAlreadyProcessed,
            receiptSaved: receiptAlreadySaved
          });
          isAlreadyProcessed = persistencePlan.complete;

          // Apply each persistence stage independently. A retry that only lacks a
          // receipt must never re-run the member mutation or alter membership dates.
          if (!isAlreadyProcessed && paymentType === 'registration' && registrationData?.uid) {
            const userUid = registrationData.uid;
            const userRef = dbAdmin.collection('users').doc(userUid);
            const now = new Date();

            if (persistencePlan.updateMember) {
              await userRef.set({
                status: 'active',
                isApproved: true,
                isPaid: true,
                paymentAmount: expectedAmountINR,
                paymentId: razorpay_payment_id,
                orderId: razorpay_order_id,
                transactionId: razorpay_payment_id,
                paymentTime: paymentTimeISO,
                paymentMethod: 'Razorpay',
                paymentStatus: 'PAYMENT_VERIFIED',
                receiptNumber: finalReceiptNumber,
                registrationDate: admin.firestore.FieldValue.serverTimestamp(),
                expiryDate: admin.firestore.Timestamp.fromDate(new Date(now.getFullYear() + 1, now.getMonth(), now.getDate())),
                renewalPending: false,
                paymentVerifiedAt: admin.firestore.FieldValue.serverTimestamp()
              }, { merge: true });
            }

            if (persistencePlan.writeReceipt) {
              await userRef.collection('receipts').doc(getRazorpayReceiptDocumentId(razorpay_payment_id)).set({
                receiptNo: memberForCheckData.receiptNumber || finalReceiptNumber,
                receiptType: 'Membership Fee',
                receiptLabel: 'Membership Registration Receipt',
                amount: expectedAmountINR,
                paymentId: razorpay_payment_id,
                orderId: razorpay_order_id,
                transactionId: razorpay_payment_id,
                paymentTime: paymentTimeISO,
                paymentMethod: 'Razorpay',
                paymentStatus: 'PAYMENT_VERIFIED',
                status: 'Paid',
                paymentDate: now.toISOString().split('T')[0],
                createdAt: admin.firestore.FieldValue.serverTimestamp(),
                memberId: registrationData.membershipId || userUid,
                source: 'payment-verification'
              }, { merge: true });
            }
          } else if (!isAlreadyProcessed && paymentType === 'renewal' && resolvedMemberId) {
            const userRef = dbAdmin.collection('users').doc(resolvedMemberId);
            const userDoc = await userRef.get();
            if (userDoc.exists) {
              const userData = userDoc.data();
              const paymentCapturedAt = payment?.created_at
                ? new Date(Number(payment.created_at) * 1000)
                : new Date();
              const now = Number.isNaN(paymentCapturedAt.getTime()) ? new Date() : paymentCapturedAt;
              const expiry = new Date(now);
              expiry.setFullYear(expiry.getFullYear() + 1);
              if (persistencePlan.updateMember) {
                await userRef.update({
                  status: 'active',
                  isApproved: true,
                  isPaid: true,
                  renewalPending: false,
                  renewalTransactionId: razorpay_payment_id,
                  renewalDate: admin.firestore.Timestamp.fromDate(now),
                  renewalApprovedAt: admin.firestore.FieldValue.serverTimestamp(),
                  renewalPaymentDate: now.toISOString().split('T')[0],
                  paymentAmount: expectedAmountINR,
                  paymentId: razorpay_payment_id,
                  orderId: razorpay_order_id,
                  transactionId: razorpay_payment_id,
                  paymentTime: paymentTimeISO,
                  paymentMethod: 'Razorpay',
                  paymentStatus: 'RENEWAL_AUTO_APPROVED',
                  expiryDate: admin.firestore.Timestamp.fromDate(expiry),
                  issueDate: admin.firestore.FieldValue.serverTimestamp(),
                  receiptNumber: finalReceiptNumber
                });
              }

              if (persistencePlan.writeReceipt) {
                await userRef.collection('receipts').doc(getRazorpayReceiptDocumentId(razorpay_payment_id)).set({
                  receiptNo: memberAlreadyProcessed && userData?.receiptNumber ? userData.receiptNumber : finalReceiptNumber,
                  receiptType: 'Membership Renewal',
                  receiptLabel: 'Membership Renewal Receipt',
                  amount: expectedAmountINR,
                  paymentId: razorpay_payment_id,
                  orderId: razorpay_order_id,
                  transactionId: razorpay_payment_id,
                  paymentTime: now.toISOString(),
                  paymentMethod: 'Razorpay',
                  paymentStatus: 'RENEWAL_AUTO_APPROVED',
                  status: 'Paid',
                  paymentDate: now.toISOString().split('T')[0],
                  createdAt: admin.firestore.FieldValue.serverTimestamp(),
                  memberId: userData?.membershipId || resolvedMemberId,
                  source: 'payment-verification'
                }, { merge: true });
              }

              // Keep every duplicate record of the same mobile in step, so the member's
              // login record never stays "pending/expired" after a verified renewal.
              try {
                const m10 = String(userData?.mobile || '').replace(/\D/g, '').slice(-10);
                if (m10.length === 10) {
                  const dupSnap = await dbAdmin.collection('users').where('mobile', 'in', [m10, `+91${m10}`, `91${m10}`]).get();
                  for (const d of dupSnap.docs) {
                    const dd: any = d.data() || {};
                    if (d.id === resolvedMemberId || dd.isAdmin === true || dd.role === 'admin' || dd.role === 'operator' || dd.role === 'DISTRICT_ADMIN') continue;
                    await d.ref.set({
                      status: 'active', isApproved: true, isPaid: true, renewalPending: false,
                      renewalTransactionId: razorpay_payment_id,
                      renewalDate: admin.firestore.Timestamp.fromDate(now),
                      renewalApprovedAt: admin.firestore.FieldValue.serverTimestamp(),
                      expiryDate: admin.firestore.Timestamp.fromDate(expiry),
                      paymentStatus: 'RENEWAL_AUTO_APPROVED'
                    }, { merge: true });
                  }
                }
              } catch (syncErr: any) {
                console.warn('[Renewal duplicate sync] skipped:', syncErr?.message || syncErr);
              }
            }
          }
        } catch (dbAdminErr: any) {
          console.error("[Firebase Admin] Verified payment persistence failed:", dbAdminErr?.message || dbAdminErr);
          return res.status(503).json({
            error: "Payment was verified, but saving the membership update failed. Please contact support before retrying."
          });
        }
      }

      return res.json({
        success: true,
        verified: true,
        alreadyProcessed: isAlreadyProcessed,
        paymentDetails: {
          paymentAmount: expectedAmountINR,
          paymentId: razorpay_payment_id,
          orderId: razorpay_order_id,
          transactionId: razorpay_payment_id,
          paymentTime: paymentTimeISO,
          paymentMethod: 'Razorpay',
          paymentStatus: statusResult,
          receiptNumber: finalReceiptNumber,
          memberId: paymentType === 'renewal' ? String(memberId || '') : String(memberId || registrationData?.uid || '')
        }
      });
    } catch (err: any) {
      console.error("Razorpay payment verification error:", err);
      return res.status(500).json({
        error: `Payment Verification Failure: ${err.message || 'Signature verification error'}`
      });
    }
  });


  // District Admin payment exception intake. This never activates or renews a member.
  // Main Admin must review it after a fresh Razorpay verification.
  app.post(["/api/payment-exceptions", "/payment-exceptions"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "Payment database is unavailable" });
      const authorization = String(req.headers.authorization || '');
      const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      if (!token) return res.status(401).json({ error: "Authentication is required" });
      const decoded = await admin.auth().verifyIdToken(token);
      const requesterSnap = await dbAdmin.collection('users').doc(decoded.uid).get();
      const requester: any = requesterSnap.exists ? requesterSnap.data() || {} : {};
      if (!(requester.role === 'operator' || requester.role === 'admin' || requester.isAdmin === true)) return res.status(403).json({ error: "District admin access is required" });
      const mobile = String(req.body?.mobile || '').replace(/\D/g, '').slice(-10);
      const paymentId = String(req.body?.paymentId || '').trim();
      const paymentType = String(req.body?.paymentType || '').toLowerCase();
      const reason = String(req.body?.reason || '').trim();
      if (!/^\d{10}$/.test(mobile)) return res.status(400).json({ error: "Valid 10-digit mobile is required" });
      if (!/^pay_[A-Za-z0-9]+$/.test(paymentId)) return res.status(400).json({ error: "Valid Razorpay Payment ID is required" });
      if (!['registration','renewal'].includes(paymentType)) return res.status(400).json({ error: "Invalid payment type" });
      if (reason.length < 3) return res.status(400).json({ error: "Reason is required" });
      const prior = await dbAdmin.collection('paymentExceptions').where('paymentId','==',paymentId).limit(1).get();
      if (!prior.empty) return res.status(409).json({ error: "This payment already has an exception request" });
      const { keyId, keySecret } = getRazorpayCredentials();
      if (!keyId || !keySecret) return res.status(503).json({ error: "Razorpay verification is unavailable" });
      const razorpay = new Razorpay({ key_id:keyId, key_secret:keySecret });
      const payment:any = await razorpay.payments.fetch(paymentId);
      const expected = paymentType === 'registration' ? 20000 : 10000;
      if (!payment || payment.status !== 'captured' || Number(payment.amount) !== expected) return res.status(400).json({ error: "Captured Razorpay payment/amount could not be verified" });
      if (Number(payment.amount_refunded || 0) > 0) return res.status(409).json({ error: "This payment has been refunded on Razorpay; it cannot be added to a member." });
      const capturedAt = payment.created_at ? new Date(Number(payment.created_at) * 1000) : new Date();
      const users = await dbAdmin.collection('users').where('mobile','==',mobile).limit(10).get();
      const ref = dbAdmin.collection('paymentExceptions').doc();
      await ref.set({
        id:ref.id,status:'PENDING_MAIN_ADMIN',paymentId,orderId:payment.order_id || '',paymentType,
        amount:Number(payment.amount)/100,currency:payment.currency || 'INR',paymentMethod:payment.method || 'Razorpay',
        paymentDate:capturedAt.toISOString().split('T')[0],paymentTime:capturedAt.toISOString(),mobile,reason,
        district:requester.district || '',submittedByUid:decoded.uid,submittedByName:requester.name || decoded.email || 'District Admin',
        submittedByEmail:decoded.email || requester.email || '',memberMatchCount:users.size,
        memberCandidates:users.docs.map(d=>{const m:any=d.data()||{};return {uid:d.id,membershipId:m.membershipId||'',name:m.name||'',district:m.district||'',status:m.status||''};}),
        createdAt:admin.firestore.FieldValue.serverTimestamp(),updatedAt:admin.firestore.FieldValue.serverTimestamp()
      });
      return res.json({success:true,requestId:ref.id,status:'PENDING_MAIN_ADMIN',paymentDate:capturedAt.toISOString().split('T')[0],paymentTime:capturedAt.toISOString(),amount:Number(payment.amount)/100});
    } catch(err:any) {
      return res.status(500).json({error:err?.error?.description || err?.message || "Payment exception submission failed"});
    }
  });

  app.get(["/api/admin/payment-exceptions", "/admin/payment-exceptions"], async (req,res) => {
    try {
      if(!dbAdmin) return res.status(503).json({error:"Payment database is unavailable"});
      const authorization=String(req.headers.authorization||''); const token=authorization.startsWith('Bearer ')?authorization.slice(7):'';
      if(!token) return res.status(401).json({error:"Main admin authentication is required"});
      const decoded=await admin.auth().verifyIdToken(token); const requesterSnap=await dbAdmin.collection('users').doc(decoded.uid).get(); const requester:any=requesterSnap.exists?requesterSnap.data()||{}:{};
      const email=String(decoded.email||'').toLowerCase(); const main=email==='hcrskerala@gmail.com'||(requester.role==='admin'&&!requester.district)||(requester.isAdmin===true&&!requester.district);
      if(!main) return res.status(403).json({error:"Main admin access is required"});
      const snap=await dbAdmin.collection('paymentExceptions').orderBy('createdAt','desc').limit(300).get();
      const requests=snap.docs.map(d=>{const x:any=d.data()||{}; const iso=(v:any)=>v?.toDate?v.toDate().toISOString():v||''; return {...x,id:d.id,createdAt:iso(x.createdAt),reviewedAt:iso(x.reviewedAt)};});
      return res.json({success:true,requests});
    } catch(err:any){return res.status(500).json({error:err?.message||"Failed to load requests"});}
  });

  app.post(["/api/admin/payment-exceptions/:id/review", "/admin/payment-exceptions/:id/review"], async (req,res) => {
    try {
      if(!dbAdmin) return res.status(503).json({error:"Payment database is unavailable"});
      const authorization=String(req.headers.authorization||''); const token=authorization.startsWith('Bearer ')?authorization.slice(7):'';
      if(!token) return res.status(401).json({error:"Main admin authentication is required"});
      const decoded=await admin.auth().verifyIdToken(token); const requesterSnap=await dbAdmin.collection('users').doc(decoded.uid).get(); const requester:any=requesterSnap.exists?requesterSnap.data()||{}:{};
      const email=String(decoded.email||'').toLowerCase(); const main=email==='hcrskerala@gmail.com'||(requester.role==='admin'&&!requester.district)||(requester.isAdmin===true&&!requester.district);
      if(!main) return res.status(403).json({error:"Main admin access is required"});
      const action=String(req.body?.action||'').toUpperCase(); const reviewReason=String(req.body?.reason||'').trim();
      if(!['APPROVE','REJECT'].includes(action)) return res.status(400).json({error:"Invalid review action"});
      if(action==='REJECT'&&reviewReason.length<3) return res.status(400).json({error:"Rejection reason is required"});
      const ref=dbAdmin.collection('paymentExceptions').doc(String(req.params.id||'')); const snap=await ref.get(); if(!snap.exists)return res.status(404).json({error:"Request not found"});
      const request:any=snap.data()||{}; if(request.status!=='PENDING_MAIN_ADMIN')return res.status(409).json({error:"Request already reviewed"});
      if(action==='REJECT'){await ref.update({status:'REJECTED',reviewReason,reviewedByUid:decoded.uid,reviewedByEmail:decoded.email||'',reviewedAt:admin.firestore.FieldValue.serverTimestamp()});return res.json({success:true,status:'REJECTED'});}
      const {keyId,keySecret}=getRazorpayCredentials(); if(!keyId||!keySecret)return res.status(503).json({error:"Razorpay verification unavailable"});
      const razorpay=new Razorpay({key_id:keyId,key_secret:keySecret}); const payment:any=await razorpay.payments.fetch(String(request.paymentId)); const expected=request.paymentType==='registration'?20000:10000;
      if(!payment||payment.status!=='captured'||Number(payment.amount)!==expected)return res.status(409).json({error:"Fresh Razorpay verification failed"});
      if (Number(payment.amount_refunded || 0) > 0) return res.status(409).json({ error: "This payment has been refunded on Razorpay; it cannot be added to a member." });
      const mobile=String(request.mobile||'').replace(/\D/g,'').slice(-10); const users=await dbAdmin.collection('users').where('mobile','==',mobile).limit(10).get(); const candidates=users.docs.filter(d=>String((d.data()||{}).status||'')!=='deleted');
      if(candidates.length!==1)return res.status(409).json({error:"Exactly one live member record is required; resolve duplicate/missing member first"});
      const memberDoc=candidates[0]; const member:any=memberDoc.data()||{}; const used=await dbAdmin.collection('payments').doc(String(request.paymentId)).get();
      if(used.exists&&(used.data()||{}).status==='SUCCESS'&&(used.data()||{}).memberId)return res.status(409).json({error:"Payment already applied"});
      const capturedAt=payment.created_at?new Date(Number(payment.created_at)*1000):new Date(); const receiptNo='RCP-'+(request.paymentType==='registration'?'REG':'REN')+'-'+String(request.paymentId).slice(-8).toUpperCase();
      if(request.paymentType==='registration'){
        await finalizePreparedRegistration({uid:memberDoc.id,paymentId:String(request.paymentId),orderId:String(payment.order_id||request.orderId||''),capturedAt,receiptNo,method:payment.method||'Razorpay',source:'main-admin-payment-exception'});
      } else {
        if(!String(member.membershipId||member.memberId||'').trim())return res.status(409).json({error:"Renewal member has no membership ID"});
        const expiry=new Date(capturedAt); expiry.setFullYear(expiry.getFullYear()+1); const paymentRef=dbAdmin.collection('payments').doc(String(request.paymentId)); const receiptRef=memberDoc.ref.collection('receipts').doc(getRazorpayReceiptDocumentId(String(request.paymentId)));
        await dbAdmin.runTransaction(async tx=>{const [fm,fp,fr]=await Promise.all([tx.get(memberDoc.ref),tx.get(paymentRef),tx.get(receiptRef)]);if(!fm.exists)throw new Error("Member missing");const pd:any=fp.exists?fp.data()||{}:{};if(pd.status==='SUCCESS'&&pd.memberId&&pd.memberId!==memberDoc.id)throw new Error("Payment belongs to another member");
          tx.set(paymentRef,{paymentId:request.paymentId,orderId:payment.order_id||request.orderId||'',amount:100,currency:'INR',paymentType:'renewal',memberId:memberDoc.id,membershipId:member.membershipId||member.memberId||'',mobile,status:'SUCCESS',paymentStatus:'PAYMENT_VERIFIED',paymentDate:capturedAt.toISOString().split('T')[0],paymentTime:capturedAt.toISOString(),verifiedAt:admin.firestore.FieldValue.serverTimestamp(),method:payment.method||'Razorpay',source:'main-admin-payment-exception'},{merge:true});
          tx.update(memberDoc.ref,{status:'active',isApproved:true,isPaid:true,renewalPending:false,renewalTransactionId:request.paymentId,renewalDate:admin.firestore.Timestamp.fromDate(capturedAt),renewalApprovedAt:admin.firestore.FieldValue.serverTimestamp(),renewalPaymentDate:capturedAt.toISOString().split('T')[0],paymentAmount:100,paymentId:request.paymentId,orderId:payment.order_id||request.orderId||'',transactionId:request.paymentId,paymentTime:capturedAt.toISOString(),paymentMethod:'Razorpay',paymentStatus:'RENEWAL_ADMIN_APPROVED',expiryDate:admin.firestore.Timestamp.fromDate(expiry),issueDate:admin.firestore.FieldValue.serverTimestamp(),receiptNumber:receiptNo});
          if(!fr.exists)tx.set(receiptRef,{receiptNo,receiptType:'Membership Renewal',receiptLabel:'Membership Renewal Receipt',amount:100,paymentId:request.paymentId,orderId:payment.order_id||request.orderId||'',transactionId:request.paymentId,paymentTime:capturedAt.toISOString(),paymentMethod:'Razorpay',paymentStatus:'RENEWAL_ADMIN_APPROVED',status:'Paid',paymentDate:capturedAt.toISOString().split('T')[0],createdAt:admin.firestore.FieldValue.serverTimestamp(),memberId:member.membershipId||member.memberId||memberDoc.id,source:'main-admin-payment-exception'});
        });
      }
      await ref.update({status:'APPROVED',reviewReason,reviewedByUid:decoded.uid,reviewedByEmail:decoded.email||'',reviewedAt:admin.firestore.FieldValue.serverTimestamp(),appliedMemberUid:memberDoc.id});
      return res.json({success:true,status:'APPROVED',memberUid:memberDoc.id});
    } catch(err:any){return res.status(500).json({error:err?.error?.description||err?.message||"Review failed"});}
  });

  app.get(["/api/admin/payments", "/admin/payments"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "Payment database is unavailable" });
      const authorization = String(req.headers.authorization || '');
      const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      if (!token) return res.status(401).json({ error: "Admin authentication is required" });
      const decoded = await admin.auth().verifyIdToken(token);
      const requester = await dbAdmin.collection('users').doc(decoded.uid).get();
      const requesterData = requester.exists ? requester.data() || {} : {};
      const requesterEmail = String(decoded.email || '').toLowerCase();
      const isAllowed = requesterEmail === 'hcrskerala@gmail.com' || requesterData.isAdmin === true || requesterData.role === 'admin';
      if (!isAllowed) return res.status(403).json({ error: "Admin access is required" });
      const requestedLimit = Number.parseInt(String(req.query.limit || '200'), 10);
      const paymentLimit = Number.isFinite(requestedLimit) ? Math.min(Math.max(requestedLimit, 1), 10000) : 200;
      const paymentSnapshot = await dbAdmin.collection('payments').orderBy('verifiedAt', 'desc').limit(paymentLimit).get();
      const usersSnapshot = await dbAdmin.collection('users').get();
      const usersByUid = new Map<string, FirebaseFirestore.DocumentData>(usersSnapshot.docs.map(d => [d.id, d.data() || {}] as const));
      const usersByMembershipId = new Map<string, FirebaseFirestore.DocumentData>(usersSnapshot.docs.map(d => {
        const data:any = d.data() || {};
        return [String(data.membershipId || data.memberId || ''), data] as const;
      }).filter(([id]) => Boolean(id)));
      const cleanMobile = (value:any) => String(value || '').replace(/\D/g, '').slice(-10);
      const usersByMobile = new Map<string, FirebaseFirestore.DocumentData>(usersSnapshot.docs.map(d => {
        const data:any = d.data() || {};
        return [cleanMobile(data.mobile), data] as const;
      }).filter(([mobile]) => Boolean(mobile)));
      const payments = paymentSnapshot.docs.map(paymentDoc => {
        const data: any = paymentDoc.data() || {};
        const verifiedAt = data.verifiedAt?.toDate ? data.verifiedAt.toDate().toISOString() : data.paymentTime || '';
        const member:any = usersByUid.get(String(data.memberId || '')) || usersByMembershipId.get(String(data.membershipId || data.memberId || '')) || usersByMobile.get(cleanMobile(data.mobile)) || {};
        return {
          id: paymentDoc.id, paymentId: data.paymentId || paymentDoc.id, orderId: data.orderId || '',
          paymentType: data.paymentType || '', amount: Number(data.amount || 0), currency: data.currency || 'INR',
          memberId: data.memberId || '', membershipId: data.membershipId || member.membershipId || member.memberId || '', name: data.name || member.name || member.fullName || '', mobile: data.mobile || member.mobile || '',
          email: data.email || member.email || '', utr: data.utr || data.rrn || data.upiReference || data.upiTransactionId || '',
          method: data.method || 'Razorpay', status: data.status || '', paymentStatus: data.paymentStatus || '',
          paymentDate: data.paymentDate || (verifiedAt ? verifiedAt.split('T')[0] : ''), paymentTime: verifiedAt
        };
      });
      return res.json({ success: true, payments });
    } catch (err: any) {
      console.error("[Admin Payments API] Error:", err?.message || err);
      return res.status(500).json({ error: "Failed to load verified payments" });
    }
  });

  // READ-ONLY HISTORICAL UPI/QR RECONCILIATION.
  // The portal used a direct merchant UPI/QR submission flow before Razorpay-only
  // payments. Those submissions stored the UTR primarily on the member document
  // and/or the member receipt subcollection, not necessarily in `payments`.
  // This endpoint deliberately performs no approval, repair or Firestore write.
  app.get(["/api/admin/historical-payment-reconciliation", "/admin/historical-payment-reconciliation"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "Payment database is unavailable" });
      const authorization = String(req.headers.authorization || '');
      const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      if (!token) return res.status(401).json({ error: "Admin authentication is required" });
      const decoded = await admin.auth().verifyIdToken(token);
      const requester = await dbAdmin.collection('users').doc(decoded.uid).get();
      const requesterData = requester.exists ? requester.data() || {} : {};
      const requesterEmail = String(decoded.email || '').toLowerCase();
      if (!(requesterEmail === 'hcrskerala@gmail.com' || requesterData.isAdmin === true || requesterData.role === 'admin')) {
        return res.status(403).json({ error: "Admin access is required" });
      }

      const cleanMobile = (value: unknown) => String(value || '').replace(/\D/g, '').slice(-10);
      const cleanReference = (value: unknown) => String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const mobile = cleanMobile(req.query.mobile);
      const transactionId = cleanReference(req.query.transactionId);
      const paymentDate = String(req.query.date || '').trim();
      const amount = Number(req.query.amount || 100);
      if (!/^\d{10}$/.test(mobile)) return res.status(400).json({ error: "A valid 10-digit mobile number is required." });
      if (transactionId.length < 6) return res.status(400).json({ error: "A valid UPI UTR / transaction ID is required." });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) return res.status(400).json({ error: "A valid payment date is required." });
      if (amount !== 100) return res.status(400).json({ error: "Historical renewal reconciliation is restricted to the ₹100 renewal fee." });

      const usersSnapshot = await dbAdmin.collection('users').get();
      const candidates = usersSnapshot.docs.filter(doc => cleanMobile((doc.data() || {}).mobile) === mobile);
      const genuineCandidates = candidates.filter(doc => {
        const data: any = doc.data() || {};
        return Boolean(String(data.membershipId || data.memberId || '').trim() && String(data.name || data.fullName || '').trim().toLowerCase() !== 'member');
      });
      const initialMemberDoc = genuineCandidates[0] || candidates[0];
      if (!initialMemberDoc) {
        return res.json({
          success: true, readOnly: true, memberFound: false, duplicateMobileRecords: 0,
          portalMatch: false, independentBankVerificationRequired: true,
          classification: 'Member not found for this mobile', matches: []
        });
      }

      const toIso = (value: any) => {
        try {
          const date = value?.toDate ? value.toDate() : value?.seconds ? new Date(value.seconds * 1000) : value ? new Date(value) : null;
          return date && !Number.isNaN(date.getTime()) ? date.toISOString() : '';
        } catch (_) { return ''; }
      };
      const storedDate = (value: any) => {
        const iso = toIso(value);
        return iso ? iso.slice(0, 10) : String(value || '').slice(0, 10);
      };
      const valueMatchesReference = (value: unknown) => cleanReference(value) === transactionId;
      const matches: any[] = [];
      const memberFields = ['renewalTransactionId', 'transactionId', 'paymentId', 'upiTransactionId', 'utr', 'rrn'];
      let matchedMemberDoc: FirebaseFirestore.QueryDocumentSnapshot | null = null;
      const orderedCandidates = [...genuineCandidates, ...candidates.filter(doc => !genuineCandidates.some(genuine => genuine.id === doc.id))];
      for (const candidate of orderedCandidates) {
        const candidateData: any = candidate.data() || {};
        let candidateMatched = false;
        for (const field of memberFields) {
          if (valueMatchesReference(candidateData[field])) {
            candidateMatched = true;
            matches.push({ source: 'member', memberUid: candidate.id, field, transactionId: candidateData[field], amount: Number(candidateData.paymentAmount || 0), paymentDate: storedDate(candidateData.renewalPaymentDate || candidateData.paymentDate), status: String(candidateData.paymentStatus || ''), paymentMethod: String(candidateData.paymentMethod || '') });
          }
        }
        const candidateReceipts = await candidate.ref.collection('receipts').get();
        for (const receiptDoc of candidateReceipts.docs) {
          const data: any = receiptDoc.data() || {};
          if ([data.transactionId, data.paymentId, data.utr, data.rrn, data.upiTransactionId].some(valueMatchesReference)) {
            candidateMatched = true;
            matches.push({ source: 'receipt', memberUid: candidate.id, id: receiptDoc.id, transactionId: data.transactionId || data.paymentId || data.utr || data.rrn || '', amount: Number(data.amount || 0), paymentDate: storedDate(data.paymentDate || data.createdAt), status: String(data.paymentStatus || data.status || ''), paymentMethod: String(data.paymentMethod || ''), receiptNo: String(data.receiptNo || '') });
          }
        }
        if (candidateMatched && !matchedMemberDoc) matchedMemberDoc = candidate;
      }

      const paymentsSnapshot = await dbAdmin.collection('payments').limit(10000).get();
      for (const paymentDoc of paymentsSnapshot.docs) {
        const data: any = paymentDoc.data() || {};
        const paymentMobile = cleanMobile(data.mobile);
        const referenceMatches = [paymentDoc.id, data.transactionId, data.paymentId, data.utr, data.rrn, data.upiReference, data.upiTransactionId].some(valueMatchesReference);
        if (referenceMatches && (!paymentMobile || paymentMobile === mobile)) {
          matches.push({ source: 'payment', id: paymentDoc.id, transactionId: data.transactionId || data.paymentId || data.utr || data.rrn || paymentDoc.id, amount: Number(data.amount || 0), paymentDate: storedDate(data.paymentDate || data.paymentTime || data.verifiedAt), status: String(data.paymentStatus || data.status || ''), paymentMethod: String(data.paymentMethod || data.method || '') });
        }
      }

      const memberDoc = matchedMemberDoc || initialMemberDoc;
      const memberData: any = memberDoc.data() || {};

      const dateMatches = matches.some(match => String(match.paymentDate || '').slice(0, 10) === paymentDate);
      const amountMatches = matches.some(match => Number(match.amount || 0) === amount);
      const portalMatch = matches.length > 0;
      const duplicateMobileRecords = candidates.length;
      let classification = 'No submitted legacy UTR found in HCRS records';
      if (duplicateMobileRecords > 1) classification = 'Multiple member records use this mobile — manual identity review required';
      else if (portalMatch && dateMatches && amountMatches) classification = 'Matching historical portal record found — bank verification still required';
      else if (portalMatch) classification = 'UTR found, but date or amount differs — manual review required';

      return res.json({
        success: true,
        readOnly: true,
        memberFound: true,
        duplicateMobileRecords,
        portalMatch,
        dateMatches,
        amountMatches,
        independentBankVerificationRequired: true,
        classification,
        member: {
          uid: memberDoc.id,
          name: memberData.name || memberData.fullName || '',
          mobile: cleanMobile(memberData.mobile),
          membershipId: memberData.membershipId || memberData.memberId || '',
          status: memberData.status || '',
          renewalPending: memberData.renewalPending === true,
          lastRenewalDate: toIso(memberData.renewalDate || memberData.lastRenewalDate),
          expiryDate: toIso(memberData.expiryDate),
          storedRenewalTransactionId: memberData.renewalTransactionId || ''
        },
        matches
      });
    } catch (err: any) {
      console.error('[Historical Payment Reconciliation] Error:', err?.message || err);
      return res.status(500).json({ error: 'Failed to run historical payment reconciliation.' });
    }
  });

  // READ-ONLY DUPLICATE MEMBER INVESTIGATION.
  // Collects every same-mobile user record plus receipts and stored payment links.
  // It deliberately performs no merge/delete; destructive cleanup must only follow
  // an explicit reviewed plan so payment and renewal history cannot be lost.
  app.get(["/api/admin/duplicate-member-investigation", "/admin/duplicate-member-investigation"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "HCRS server database connection is unavailable." });
      const authorization = String(req.headers.authorization || '');
      const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      if (!token) return res.status(401).json({ error: "Admin authentication is required" });
      const decoded = await admin.auth().verifyIdToken(token);
      const requester = await dbAdmin.collection('users').doc(decoded.uid).get();
      const requesterData:any = requester.exists ? requester.data() || {} : {};
      const requesterEmail = String(decoded.email || '').toLowerCase();
      if (!(requesterEmail === 'hcrskerala@gmail.com' || requesterData.isAdmin === true || requesterData.role === 'admin')) {
        return res.status(403).json({ error: "Admin access is required" });
      }
      const cleanMobile = (v:any) => String(v || '').replace(/\D/g, '').slice(-10);
      const mobile = cleanMobile(req.query.mobile);
      if (!/^\d{10}$/.test(mobile)) return res.status(400).json({ error: "A valid 10-digit mobile number is required." });
      const toIso = (value:any) => {
        try {
          const d = value?.toDate ? value.toDate() : value?.seconds ? new Date(value.seconds * 1000) : value ? new Date(value) : null;
          return d && !Number.isNaN(d.getTime()) ? d.toISOString() : '';
        } catch (_) { return ''; }
      };
      const usersSnap = await dbAdmin.collection('users').get();
      const candidates = usersSnap.docs.filter(d => cleanMobile((d.data() || {}).mobile || (d.data() || {}).phone || (d.data() || {}).phoneNumber || (d.data() || {}).mobileNumber) === mobile);
      const paymentsSnap = await dbAdmin.collection('payments').limit(10000).get();
      const rows:any[] = [];
      for (const d of candidates) {
        const x:any = d.data() || {};
        const membershipId = String(x.membershipId || x.memberId || '');
        const receiptsSnap = await dbAdmin.collection('users').doc(d.id).collection('receipts').get();
        const receipts = receiptsSnap.docs.map(r => {
          const y:any = r.data() || {};
          return { id:r.id, amount:Number(y.amount || 0), type:y.type || y.paymentType || y.purpose || '', paymentId:y.paymentId || '', transactionId:y.transactionId || y.utr || '', date:toIso(y.date || y.paymentDate || y.createdAt || y.issuedAt) };
        });
        const payments = paymentsSnap.docs.filter(p => {
          const y:any = p.data() || {};
          return String(y.memberId || '') === d.id || String(y.memberId || '') === membershipId || String(y.membershipId || '') === membershipId || cleanMobile(y.mobile) === mobile;
        }).map(p => {
          const y:any = p.data() || {};
          return { id:p.id, paymentId:y.paymentId || p.id, amount:Number(y.amount || 0), type:y.paymentType || '', status:y.paymentStatus || y.status || '', method:y.method || '', date:toIso(y.verifiedAt || y.paymentTime || y.paymentDate) };
        });
        const renewalReceipts = receipts.filter(r => Number(r.amount) === 100 || String(r.type).toLowerCase().includes('renew'));
        const joiningReceipts = receipts.filter(r => Number(r.amount) === 200 || String(r.type).toLowerCase().includes('join') || String(r.type).toLowerCase().includes('registration'));
        const directlyLinkedPayments = payments.filter(p => {
          const raw:any = paymentsSnap.docs.find(pd => pd.id === p.id)?.data() || {};
          return String(raw.memberId || '') === d.id || String(raw.memberId || '') === membershipId || String(raw.membershipId || '') === membershipId;
        });
        const score = renewalReceipts.length * 100 + directlyLinkedPayments.length * 80 + joiningReceipts.length * 40 +
          (String(x.membership_type || x.membershipType || membershipId).toUpperCase().includes('LIFE') ? 30 : 0) +
          (String(x.status || '').toLowerCase() === 'active' ? 10 : 0);
        rows.push({
          uid:d.id, name:x.name || x.fullName || '', mobile, membershipId, serial:x.serialNumber || x.serial || '',
          status:x.status || '', registrationDate:toIso(x.registrationDate || x.createdAt), expiryDate:toIso(x.expiryDate),
          renewalDate:toIso(x.renewalDate || x.lastRenewalDate), renewalPending:x.renewalPending === true,
          receipts, payments, renewalReceiptCount:renewalReceipts.length, joiningReceiptCount:joiningReceipts.length,
          directlyLinkedPaymentCount:directlyLinkedPayments.length, score
        });
      }
      rows.sort((a,b) => b.score - a.score || Date.parse(a.registrationDate || '9999-12-31') - Date.parse(b.registrationDate || '9999-12-31'));
      const top = rows[0];
      const second = rows[1];
      const decisive = Boolean(top && rows.length > 1 && (top.score > (second?.score || 0) || ((Number(top.serial || 0) > 0) && (Number(second?.serial || 0) > 0) && Number(top.serial) < Number(second.serial))));
      return res.json({
        success:true, readOnly:true, mobile, duplicate:Boolean(rows.length > 1), records:rows,
        recommendation: rows.length < 2 ? 'NO_DUPLICATE' : decisive ? 'SYSTEM_RECOMMENDS_KEEP' : 'MANUAL_REVIEW',
        keepUid: decisive ? top.uid : '', keepMembershipId: decisive ? top.membershipId : '',
        safety: 'No record was merged, deleted, archived, or modified.'
      });
    } catch (err:any) {
      console.error("[Duplicate Member Investigation] Error:", err?.message || err);
      return res.status(500).json({ error: "Failed to investigate duplicate member records." });
    }
  });

  // ATOMIC MOBILE RESERVATION: creation flows can claim one canonical mobile before creating a member.
  app.post(["/api/member/mobile-reservation", "/member/mobile-reservation"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error:"Database unavailable" });
      const cleanMobile=(v:any)=>String(v||'').replace(/\D/g,'').slice(-10);
      const mobile=cleanMobile(req.body?.mobile);
      if (!/^\d{10}$/.test(mobile)) return res.status(400).json({ error:"Valid mobile required" });
      const ref=dbAdmin.collection('member_mobile_index').doc(mobile);
      await dbAdmin.runTransaction(async tx => {
        const existing=await tx.get(ref);
        if (existing.exists) throw new Error("MOBILE_ALREADY_REGISTERED");
        const usersSnap=await dbAdmin.collection('users').get();
        const found=usersSnap.docs.find(d=>cleanMobile((d.data()||{}).mobile||(d.data()||{}).phone||(d.data()||{}).phoneNumber||(d.data()||{}).mobileNumber)===mobile);
        if(found) throw new Error("MOBILE_ALREADY_REGISTERED");
        tx.create(ref,{ mobile, reservedAt:admin.firestore.FieldValue.serverTimestamp(), status:'reserved' });
      });
      return res.json({ success:true, mobile });
    } catch(err:any) {
      if(String(err?.message||'').includes('MOBILE_ALREADY_REGISTERED')) return res.status(409).json({ error:"This mobile number is already registered." });
      return res.status(500).json({ error:"Mobile duplicate check failed." });
    }
  });

  // ADMIN DUPLICATE MEMBER MERGE.
  // Preserves an audit snapshot and receipts, then removes redundant user documents.
  app.post(["/api/admin/duplicate-member-merge", "/admin/duplicate-member-merge"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "HCRS server database connection is unavailable." });
      const authorization = String(req.headers.authorization || '');
      const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      if (!token) return res.status(401).json({ error: "Admin authentication is required" });
      const decoded = await admin.auth().verifyIdToken(token);
      const requester = await dbAdmin.collection('users').doc(decoded.uid).get();
      const requesterData:any = requester.exists ? requester.data() || {} : {};
      const requesterEmail = String(decoded.email || '').toLowerCase();
      if (!(requesterEmail === 'hcrskerala@gmail.com' || requesterData.isAdmin === true || requesterData.role === 'admin')) {
        return res.status(403).json({ error: "Admin access is required" });
      }
      const cleanMobile = (v:any) => String(v || '').replace(/\D/g, '').slice(-10);
      const mobile = cleanMobile(req.body?.mobile);
      const keepUid = String(req.body?.keepUid || '').trim();
      if (!/^\d{10}$/.test(mobile) || !keepUid) return res.status(400).json({ error: "Mobile and KEEP UID are required." });

      const usersSnap = await dbAdmin.collection('users').get();
      const candidates = usersSnap.docs.filter(d => cleanMobile((d.data() || {}).mobile || (d.data() || {}).phone || (d.data() || {}).phoneNumber || (d.data() || {}).mobileNumber) === mobile);
      if (candidates.length < 2) return res.status(409).json({ error: "No duplicate member records remain for this mobile." });
      const keepDoc = candidates.find(d => d.id === keepUid);
      if (!keepDoc) return res.status(400).json({ error: "Selected KEEP record does not belong to this mobile." });

      const keepData:any = keepDoc.data() || {};
      const duplicates = candidates.filter(d => d.id !== keepUid);
      const merged:any = { ...keepData, mobile, duplicateCleanupAt: admin.firestore.FieldValue.serverTimestamp(), duplicateCleanupBy: decoded.uid };
      const fillFields = ['name','fullName','membershipId','memberId','serialNumber','serial','district','districtCode','address','post','pin','email','membership_type','membershipType'];
      const dateMs = (v:any) => { try { const d=v?.toDate?v.toDate():v?.seconds?new Date(v.seconds*1000):v?new Date(v):null; return d&&!Number.isNaN(d.getTime())?d.getTime():0; } catch(_){ return 0; } };
      for (const dup of duplicates) {
        const x:any = dup.data() || {};
        for (const key of fillFields) if (!String(merged[key] || '').trim() && String(x[key] || '').trim()) merged[key] = x[key];
        for (const key of ['renewalDate','lastRenewalDate','expiryDate']) if (dateMs(x[key]) > dateMs(merged[key])) merged[key] = x[key];
        if (!merged.renewalTransactionId && x.renewalTransactionId) merged.renewalTransactionId = x.renewalTransactionId;
        if (!merged.renewalPaymentId && x.renewalPaymentId) merged.renewalPaymentId = x.renewalPaymentId;
      }

      const archiveRef = dbAdmin.collection('duplicate_member_merge_audit').doc();
      await archiveRef.set({
        mobile, keepUid, removedUids: duplicates.map(d => d.id), mergedAt: admin.firestore.FieldValue.serverTimestamp(),
        mergedBy: decoded.uid, keepBefore: keepData,
        duplicatesBefore: duplicates.map(d => ({ uid:d.id, data:d.data() || {} }))
      });
      await keepDoc.ref.set(merged, { merge:true });

      let receiptsMoved = 0;
      for (const dup of duplicates) {
        const receipts = await dup.ref.collection('receipts').get();
        for (const receipt of receipts.docs) {
          const targetId = `merged_${dup.id}_${receipt.id}`;
          await keepDoc.ref.collection('receipts').doc(targetId).set({ ...(receipt.data() || {}), mergedFromUid:dup.id, mergedAt:admin.firestore.FieldValue.serverTimestamp() }, { merge:true });
          receiptsMoved++;
        }
      }

      const verify = await keepDoc.ref.get();
      if (!verify.exists) throw new Error("KEEP record verification failed; duplicates were not removed.");
      for (const dup of duplicates) {
        const receipts = await dup.ref.collection('receipts').get();
        const batch = dbAdmin.batch();
        receipts.docs.forEach(r => batch.delete(r.ref));
        batch.delete(dup.ref);
        await batch.commit();
      }
      return res.json({ success:true, mobile, keepUid, removedUids:duplicates.map(d=>d.id), receiptsMoved, auditId:archiveRef.id });
    } catch (err:any) {
      console.error("[Duplicate Member Merge] Error:", err?.message || err);
      return res.status(500).json({ error: err?.message || "Duplicate member merge failed." });
    }
  });

  // READ-ONLY PAYMENT RECONCILIATION: compare Razorpay with HCRS records/member status.
  // This endpoint never captures/refunds payments and never writes to Firebase.
  app.get(["/api/admin/payment-reconciliation", "/admin/payment-reconciliation"], async (req, res) => {
    try {
      // Reconciliation needs Firebase Admin for HCRS cross-checks. If Admin is not
      // available on a preview deployment, return a diagnostic instead of implying
      // that the member/payment itself is missing.
      if (!dbAdmin) {
        return res.status(503).json({
          error: "HCRS server database connection is unavailable in this deployment.",
          code: "FIREBASE_ADMIN_UNAVAILABLE",
          firebaseAdminInitialized: admin.apps.length > 0,
          serviceAccountConfigured: Boolean(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.GOOGLE_SERVICE_ACCOUNT_JSON),
          hint: "Check FIREBASE_SERVICE_ACCOUNT_JSON for this Vercel Preview environment."
        });
      }
      const authorization = String(req.headers.authorization || '');
      const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      if (!token) return res.status(401).json({ error: "Admin authentication is required" });
      const decoded = await admin.auth().verifyIdToken(token);
      const requester = await dbAdmin.collection('users').doc(decoded.uid).get();
      const requesterData = requester.exists ? requester.data() || {} : {};
      const requesterEmail = String(decoded.email || '').toLowerCase();
      const isAllowed = requesterEmail === 'hcrskerala@gmail.com' || requesterData.isAdmin === true || requesterData.role === 'admin';
      if (!isAllowed) return res.status(403).json({ error: "Admin access is required" });

      const dateParam = String(req.query.date || '').trim();
      const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      const queryMobile = String(req.query.mobile || '').replace(/\D/g, '').slice(-10);
      if (!/^\d{10}$/.test(queryMobile)) return res.status(400).json({ error: "A valid 10-digit mobile number is required." });

      const [year, month, day] = targetDate.split('-').map(Number);
      const startMs = Date.UTC(year, month - 1, day, -5, -30, 0, 0);
      const endMs = startMs + 24 * 60 * 60 * 1000;
      const from = Math.floor(startMs / 1000);
      const to = Math.floor((endMs - 1) / 1000);
      const { keyId, keySecret } = getRazorpayCredentials();
      if (!keyId || !keySecret) return res.status(503).json({ error: "Razorpay credentials are unavailable." });
      const authHeader = "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");

      // Find the member by mobile without changing any record.
      const usersSnap = await dbAdmin.collection('users').get();
      const cleanMobile = (v: any) => String(v || '').replace(/\D/g, '').slice(-10);
      const memberDocs = usersSnap.docs.filter(d => cleanMobile((d.data() || {}).mobile) === queryMobile);
      const member = memberDocs.find(d => {
        const x:any = d.data() || {};
        return Boolean(String(x.membershipId || x.memberId || '').trim() && String(x.name || x.fullName || '').trim().toLowerCase() !== 'member');
      }) || memberDocs[0];
      const memberData:any = member?.data() || {};

      const razorpayRows:any[] = [];
      let skip = 0;
      while (skip < 1000) {
        const url = `https://api.razorpay.com/v1/payments?from=${from}&to=${to}&count=100&skip=${skip}`;
        const rpRes = await fetch(url, { headers: { Authorization: authHeader } });
        const rpBody:any = await rpRes.json().catch(() => ({}));
        if (!rpRes.ok) return res.status(rpRes.status || 502).json({ error: rpBody?.error?.description || "Razorpay reconciliation lookup failed." });
        const items:any[] = Array.isArray(rpBody.items) ? rpBody.items : [];
        for (const p of items) {
          if (!p?.order_id || !['captured','authorized'].includes(String(p.status || ''))) continue;
          let order:any = null;
          try {
            const oRes = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(p.order_id)}`, { headers: { Authorization: authHeader } });
            if (oRes.ok) order = await oRes.json();
          } catch (_) {}
          const notes = order?.notes || p?.notes || {};
          const noteMobile = cleanMobile(notes.mobile);
          const noteMemberId = String(notes.memberId || '').trim();
          const memberIdMatches = Boolean(member && (noteMemberId === member.id || noteMemberId === String(memberData.membershipId || memberData.memberId || '')));
          if (noteMobile !== queryMobile && !memberIdMatches) continue;

          const payDoc = await dbAdmin.collection('payments').doc(String(p.id)).get();
          const payData:any = payDoc.exists ? payDoc.data() || {} : {};
          const currentExpiry = memberData.expiryDate?.toDate ? memberData.expiryDate.toDate() : (memberData.expiryDate ? new Date(memberData.expiryDate) : null);
          const active = String(memberData.status || '').toLowerCase() === 'active' && memberData.renewalPending !== true && currentExpiry instanceof Date && !Number.isNaN(currentExpiry.getTime()) && currentExpiry.getTime() > Date.now();
          const recorded = payDoc.exists && payData.status === 'SUCCESS';
          let receiptSaved = false;
          if (member && recorded && active) {
            const receiptsRef = dbAdmin.collection('users').doc(member.id).collection('receipts');
            const [deterministicReceipt, paymentReceipt, transactionReceipt] = await Promise.all([
              receiptsRef.doc(getRazorpayReceiptDocumentId(String(p.id || ''))).get(),
              receiptsRef.where('paymentId', '==', String(p.id || '')).limit(1).get(),
              receiptsRef.where('transactionId', '==', String(p.id || '')).limit(1).get()
            ]);
            receiptSaved = deterministicReceipt.exists || !paymentReceipt.empty || !transactionReceipt.empty;
          }
          let reconciliationStatus = 'Captured — HCRS record missing';
          if (recorded && active && receiptSaved) reconciliationStatus = 'Captured — Renewal active';
          else if (recorded && active && !receiptSaved) reconciliationStatus = 'Captured — Receipt missing';
          else if (recorded && !active) reconciliationStatus = 'Captured — Auto-approval mismatch';
          razorpayRows.push({
            paymentId: p.id || '', orderId: p.order_id || '', amount: Number(p.amount || 0) / 100,
            razorpayStatus: p.status || '', method: p.method || '', createdAt: p.created_at ? new Date(Number(p.created_at) * 1000).toISOString() : '',
            paymentType: notes.paymentType || (Number(p.amount) === 10000 ? 'renewal' : Number(p.amount) === 20000 ? 'registration' : ''),
            hcrsPaymentRecorded: recorded, hcrsPaymentStatus: payData.paymentStatus || payData.status || '',
            memberUid: member?.id || '', membershipId: memberData.membershipId || memberData.memberId || '',
            memberName: memberData.name || memberData.fullName || '', memberStatus: memberData.status || '',
            renewalPending: memberData.renewalPending === true, expiryDate: currentExpiry instanceof Date && !Number.isNaN(currentExpiry.getTime()) ? currentExpiry.toISOString() : '',
            reconciliationStatus
          });
        }
        if (items.length < 100) break;
        skip += 100;
      }
      razorpayRows.sort((a,b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return res.json({ success:true, readOnly:true, date:targetDate, mobile:queryMobile, memberFound:Boolean(member), rows:razorpayRows });
    } catch (err:any) {
      console.error("[Payment Reconciliation] Error:", err?.message || err);
      return res.status(500).json({ error: "Failed to run read-only payment reconciliation." });
    }
  });

  // HELP DESK (main admin only, read-only): Razorpay payments made from one mobile number in a
  // date window (max 16 days per call; the browser walks back 60 days in steps). Matches the
  // payment's contact number or its notes.mobile, then says whether HCRS recorded it.
  // A Razorpay payment refunded in full is cancelled in HCRS automatically: the payment record and its
  // receipt become "Refunded" (nothing is deleted), the member's top-level payment fields move to another
  // successful payment if one exists, and an audit entry is written. Expiry is never changed here.
  const isFullyRefunded = (p: any) => p && (p.status === 'refunded' || (Number(p.amount_refunded || 0) > 0 && Number(p.amount_refunded || 0) >= Number(p.amount || 0)));
  const markRazorpayRefund = async (p: any, by: string): Promise<boolean> => {
    if (!dbAdmin || !isFullyRefunded(p)) return false;
    const paymentId = String(p.id || '');
    if (!paymentId) return false;
    const payRef = dbAdmin.collection('payments').doc(paymentId);
    const payDoc = await payRef.get();
    const pd: any = payDoc.exists ? payDoc.data() || {} : {};
    if (pd.status === 'REFUNDED') return false;
    await payRef.set({
      paymentId, orderId: p.order_id || pd.orderId || '', amount: Number(p.amount || 0) / 100,
      status: 'REFUNDED', paymentStatus: 'REFUNDED', previousStatus: pd.status || '',
      amountRefunded: Number(p.amount_refunded || p.amount || 0) / 100,
      refundedAt: admin.firestore.FieldValue.serverTimestamp(), refundSource: by
    }, { merge: true });
    const memberUid = String(pd.memberId || '');
    if (memberUid) {
      const userRef = dbAdmin.collection('users').doc(memberUid);
      const [rcpA, rcpB, rcpC, userDoc] = await Promise.all([
        userRef.collection('receipts').doc(getRazorpayReceiptDocumentId(paymentId)).get(),
        userRef.collection('receipts').where('paymentId', '==', paymentId).get(),
        userRef.collection('receipts').where('transactionId', '==', paymentId).get(),
        userRef.get()
      ]);
      const refs = new Map<string, any>();
      if (rcpA.exists) refs.set(rcpA.ref.path, rcpA.ref);
      [...rcpB.docs, ...rcpC.docs].forEach(d => refs.set(d.ref.path, d.ref));
      for (const r of refs.values()) await r.set({ status: 'Refunded', paymentStatus: 'REFUNDED', refunded: true, refundedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
      if (userDoc.exists) {
        const u: any = userDoc.data() || {};
        if ([u.paymentId, u.transactionId, u.renewalTransactionId].includes(paymentId)) {
          const others = await dbAdmin.collection('payments').where('memberId', '==', memberUid).where('status', '==', 'SUCCESS').get();
          const alt = others.docs.map(d => ({ id: d.id, ...(d.data() as any) })).filter(x => x.id !== paymentId)
            .sort((a, b) => String(b.paymentTime || '').localeCompare(String(a.paymentTime || '')))[0];
          if (alt) {
            const altReceipt = `RCP-${alt.paymentType === 'registration' ? 'REG' : 'REN'}-${String(alt.id).slice(-8).toUpperCase()}`;
            await userRef.set({ paymentId: alt.id, transactionId: alt.id, ...(alt.paymentType === 'renewal' ? { renewalTransactionId: alt.id } : {}), receiptNumber: altReceipt, refundedPaymentId: paymentId }, { merge: true });
          } else {
            await userRef.set({ refundedPaymentId: paymentId }, { merge: true });
          }
        }
      }
    }
    await dbAdmin.collection('claimAuditLog').add({
      action: 'payment_refunded_auto', paymentId, memberUid, amount: Number(p.amount || 0) / 100,
      by, at: admin.firestore.FieldValue.serverTimestamp()
    });
    return true;
  };

  const buildRazorpayRows = async (items: any[], whoUid: string) => {
    const clean = (v: any) => String(v || '').replace(/\D/g, '').slice(-10);
    // Cancel fully refunded payments in HCRS first, so the list shows the final state.
    for (const p of items) { if (isFullyRefunded(p)) { try { await markRazorpayRefund(p, `razorpay-panel:${whoUid}`); } catch (_) {} } }
    const payRefs = items.map(p => dbAdmin!.collection('payments').doc(String(p.id)));
    const payDocs = payRefs.length ? await dbAdmin.getAll(...payRefs) : [];
    const payMap = new Map<string, any>(payDocs.map(x => [x.id, x.exists ? x.data() : null]));
    const memberIds = new Set<string>();
    items.forEach(p => { const pd = payMap.get(String(p.id)); const mid = String(pd?.memberId || p?.notes?.memberId || ''); if (mid && !mid.includes('/')) memberIds.add(mid); });
    const userDocs = memberIds.size ? await dbAdmin.getAll(...[...memberIds].map(id => dbAdmin!.collection('users').doc(id))) : [];
    const userMap = new Map<string, any>(userDocs.map(x => [x.id, x.exists ? x.data() : null]));
    const rows = items.map(p => {
      const notes = p?.notes || {};
      const pd: any = payMap.get(String(p.id)) || null;
      const memberUid = String(pd?.memberId || notes.memberId || '');
      const u: any = userMap.get(memberUid) || null;
      const paymentType = notes.paymentType || (Number(p.amount) === 10000 ? 'renewal' : Number(p.amount) === 20000 ? 'registration' : '');
      const refunded = isFullyRefunded(p) || pd?.status === 'REFUNDED';
      const hcrsRecorded = pd?.status === 'SUCCESS';
      const state = refunded ? 'refunded' : p.status === 'captured' ? (hcrsRecorded ? 'recorded' : 'unrecorded') : (p.status === 'failed' ? 'failed' : String(p.status || ''));
      return {
        paymentId: p.id, orderId: p.order_id || '', amount: Number(p.amount || 0) / 100, status: p.status || '', method: p.method || '',
        createdAt: p.created_at ? new Date(Number(p.created_at) * 1000).toISOString() : '', paymentType, state, hcrsRecorded, refunded,
        mobile: clean(notes.mobile || p.contact || u?.mobile), memberUid, name: u?.name || u?.fullName || '', membershipId: u?.membershipId || u?.memberId || '',
        vpa: p.vpa || '', errorReason: p.error_description || '', utr: String(p?.acquirer_data?.rrn || p?.acquirer_data?.upi_transaction_id || '')
      };
    });
    // Duplicate = same mobile + same payment type, more than one live captured payment that day.
    const groups = new Map<string, any[]>();
    rows.filter(r => r.status === 'captured' && !r.refunded && r.mobile).forEach(r => { const k = `${r.mobile}|${r.paymentType}`; groups.set(k, [...(groups.get(k) || []), r]); });
    // Refund eligibility: not recorded in HCRS, or the member has another successful payment of the same type.
    for (const r of rows as any[]) {
      const g = groups.get(`${r.mobile}|${r.paymentType}`) || [];
      r.duplicate = g.length > 1;
      r.canRefund = false; r.refundBlock = '';
      if (r.status !== 'captured' || r.refunded) continue;
      if (!r.hcrsRecorded) { r.canRefund = true; continue; }
      const others = await dbAdmin.collection('payments').where('memberId', '==', r.memberUid).where('status', '==', 'SUCCESS').get();
      const hasOther = others.docs.some(x => x.id !== r.paymentId && String((x.data() as any).paymentType || '') === String(r.paymentType || ''));
      r.canRefund = hasOther;
      r.refundBlock = hasOther ? '' : 'only_payment';
    }
    rows.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const sum = (f: (r: any) => boolean) => rows.filter(f).reduce((t, r) => t + r.amount, 0);
    const summary = {
      total: rows.length,
      captured: rows.filter(r => r.status === 'captured' && !r.refunded).length,
      recorded: rows.filter(r => r.state === 'recorded').length,
      unrecorded: rows.filter(r => r.state === 'unrecorded').length,
      refunded: rows.filter(r => r.state === 'refunded').length,
      failed: rows.filter(r => r.state === 'failed').length,
      duplicates: rows.filter((r: any) => r.duplicate).length,
      amountCaptured: sum(r => r.status === 'captured' && !r.refunded),
      amountRefunded: sum(r => r.refunded)
    };
    return { rows, summary };
  };

  // RAZORPAY DAY VIEW (main admin only): every Razorpay payment of one IST day with its HCRS status,
  // member, duplicate warning and whether it may be refunded from HCRS.
  app.get(["/api/admin/razorpay-day", "/admin/razorpay-day"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "HCRS server database connection is unavailable." });
      const who = await getRequestIdentity(req);
      if (!who || !who.isMain) return res.status(403).json({ error: "Main admin access is required" });
      const dateStr = String(req.query.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return res.status(400).json({ error: "date (YYYY-MM-DD) is required." });
      const [y, m, d] = dateStr.split('-').map(Number);
      const fromMs = Date.UTC(y, m - 1, d, -5, -30, 0, 0), toMs = fromMs + 86400000 - 1;
      const { keyId, keySecret } = getRazorpayCredentials();
      if (!keyId || !keySecret) return res.status(503).json({ error: "Razorpay credentials are unavailable." });
      const authHeader = "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");
      const clean = (v: any) => String(v || '').replace(/\D/g, '').slice(-10);
      const items: any[] = [];
      for (let skip = 0; skip < 3000; skip += 100) {
        const r = await fetch(`https://api.razorpay.com/v1/payments?from=${Math.floor(fromMs / 1000)}&to=${Math.floor(toMs / 1000)}&count=100&skip=${skip}`, { headers: { Authorization: authHeader } });
        const b: any = await r.json().catch(() => ({}));
        if (!r.ok) return res.status(r.status || 502).json({ error: b?.error?.description || "Razorpay lookup failed." });
        const list: any[] = Array.isArray(b.items) ? b.items : [];
        items.push(...list);
        if (list.length < 100) break;
      }
      const { rows, summary } = await buildRazorpayRows(items, who.uid);
      return res.json({ success: true, date: dateStr, summary, rows });
    } catch (err: any) {
      console.error("[Razorpay Day] Error:", err?.message || err);
      return res.status(500).json({ error: "Razorpay day lookup failed." });
    }
  });

  // RAZORPAY SEARCH (main admin only): Payment ID, Order ID, or mobile / 12-digit UPI UTR / UPI ID in the last 30 days.
  app.get(["/api/admin/razorpay-search", "/admin/razorpay-search"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "HCRS server database connection is unavailable." });
      const who = await getRequestIdentity(req);
      if (!who || !who.isMain) return res.status(403).json({ error: "Main admin access is required" });
      const q = String(req.query.q || '').trim();
      if (q.length < 6) return res.status(400).json({ error: "Enter a Payment ID, Order ID, mobile number or UPI UTR." });
      const { keyId, keySecret } = getRazorpayCredentials();
      if (!keyId || !keySecret) return res.status(503).json({ error: "Razorpay credentials are unavailable." });
      const authHeader = "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");
      const rp = async (url: string) => { const r = await fetch(url, { headers: { Authorization: authHeader } }); const b: any = await r.json().catch(() => ({})); if (!r.ok) throw new Error(b?.error?.description || 'Razorpay lookup failed'); return b; };
      let items: any[] = [];
      if (/^pay_[A-Za-z0-9]+$/.test(q)) {
        items = [await rp(`https://api.razorpay.com/v1/payments/${encodeURIComponent(q)}`)];
      } else if (/^order_[A-Za-z0-9]+$/.test(q)) {
        const b = await rp(`https://api.razorpay.com/v1/orders/${encodeURIComponent(q)}/payments`);
        items = Array.isArray(b.items) ? b.items : [];
      } else {
        const digits = q.replace(/\D/g, '');
        const mobile = digits.length >= 10 && digits.length <= 12 && !/^\d{12}$/.test(q) ? digits.slice(-10) : '';
        const utr = /^\d{12}$/.test(q) ? q : '';
        const vpa = q.includes('@') ? q.toLowerCase() : '';
        const clean = (v: any) => String(v || '').replace(/\D/g, '').slice(-10);
        const nowS = Math.floor(Date.now() / 1000), fromS = nowS - 30 * 86400;
        for (let skip = 0; skip < 5000; skip += 100) {
          const b = await rp(`https://api.razorpay.com/v1/payments?from=${fromS}&to=${nowS}&count=100&skip=${skip}`);
          const list: any[] = Array.isArray(b.items) ? b.items : [];
          for (const p of list) {
            const ad = p?.acquirer_data || {};
            const hit = (utr && (String(ad.rrn || '') === utr || String(ad.upi_transaction_id || '') === utr || String(ad.bank_transaction_id || '') === utr))
              || (mobile && (clean(p.contact) === mobile || clean(p?.notes?.mobile) === mobile))
              || (vpa && String(p.vpa || '').toLowerCase() === vpa);
            if (hit) items.push(p);
          }
          if (list.length < 100) break;
        }
      }
      const { rows, summary } = await buildRazorpayRows(items, who.uid);
      return res.json({ success: true, q, summary, rows });
    } catch (err: any) {
      console.error("[Razorpay Search] Error:", err?.message || err);
      return res.status(500).json({ error: err?.message || "Razorpay search failed." });
    }
  });

  // RAZORPAY REFUND (main admin only). Allowed only for a captured payment that HCRS has NOT recorded, or
  // whose member has another successful payment of the same type (double payment). Reason is required.
  app.post(["/api/admin/razorpay-refund", "/admin/razorpay-refund"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "HCRS server database connection is unavailable." });
      const who = await getRequestIdentity(req);
      if (!who || !who.isMain) return res.status(403).json({ error: "Main admin access is required" });
      const paymentId = String(req.body?.paymentId || '').trim();
      const reason = String(req.body?.reason || '').trim().slice(0, 300);
      if (!/^pay_[A-Za-z0-9]+$/.test(paymentId)) return res.status(400).json({ error: "Invalid payment id." });
      if (reason.length < 4) return res.status(400).json({ error: "Refund reason is required." });
      const { keyId, keySecret } = getRazorpayCredentials();
      if (!keyId || !keySecret) return res.status(503).json({ error: "Razorpay credentials are unavailable." });
      const authHeader = "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");
      const pRes = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, { headers: { Authorization: authHeader } });
      const payment: any = await pRes.json().catch(() => ({}));
      if (!pRes.ok) return res.status(502).json({ error: payment?.error?.description || "Could not read payment from Razorpay." });
      if (payment.status !== 'captured' || Number(payment.amount_refunded || 0) > 0) return res.status(409).json({ error: `Payment is '${payment.status}'${Number(payment.amount_refunded || 0) > 0 ? ' and already (partly) refunded' : ''}; it cannot be refunded here.` });
      const pd: any = (await dbAdmin.collection('payments').doc(paymentId).get()).data() || {};
      if (pd.status === 'SUCCESS') {
        const memberUid = String(pd.memberId || '');
        const others = memberUid ? await dbAdmin.collection('payments').where('memberId', '==', memberUid).where('status', '==', 'SUCCESS').get() : null;
        const type = String(pd.paymentType || payment?.notes?.paymentType || '');
        const hasOther = !!others && others.docs.some(x => x.id !== paymentId && String((x.data() as any).paymentType || '') === type);
        if (!hasOther) return res.status(409).json({ error: "This is the member's only recorded payment. Refunding it would leave the membership unpaid, so it is blocked here. Use the Razorpay dashboard if this refund is really intended." });
      }
      const rRes = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}/refund`, {
        method: 'POST', headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: Number(payment.amount), speed: 'normal', notes: { reason, by: who.email || who.uid, source: 'HCRS admin' } })
      });
      const refund: any = await rRes.json().catch(() => ({}));
      if (!rRes.ok) return res.status(rRes.status || 502).json({ error: refund?.error?.description || "Razorpay refused the refund." });
      let after: any = null;
      try { const a = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, { headers: { Authorization: authHeader } }); after = await a.json(); } catch (_) {}
      const forMark = isFullyRefunded(after) ? after : { ...payment, amount_refunded: Number(payment.amount) };
      await markRazorpayRefund(forMark, `admin-refund:${who.uid}`);
      await dbAdmin.collection('claimAuditLog').add({
        action: 'razorpay_refund', paymentId, refundId: refund.id || '', amount: Number(payment.amount) / 100, reason,
        memberUid: String(pd.memberId || payment?.notes?.memberId || ''), by: who.uid, byEmail: who.email || '', at: admin.firestore.FieldValue.serverTimestamp()
      });
      return res.json({ success: true, refundId: refund.id || '', status: refund.status || '', amount: Number(payment.amount) / 100 });
    } catch (err: any) {
      console.error("[Razorpay Refund] Error:", err?.message || err);
      return res.status(500).json({ error: "Refund failed." });
    }
  });

  app.get(["/api/admin/helpdesk-payments", "/admin/helpdesk-payments"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "HCRS server database connection is unavailable." });
      const who = await getRequestIdentity(req);
      if (!who || !who.isMain) return res.status(403).json({ error: "Main admin access is required" });
      const clean = (v: any) => String(v || '').replace(/\D/g, '').slice(-10);
      const mobile = clean(req.query.mobile);
      if (!/^\d{10}$/.test(mobile)) return res.status(400).json({ error: "A valid 10-digit mobile number is required." });
      const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);
      const fromStr = String(req.query.from || ''), toStr = String(req.query.to || '');
      if (!isDate(fromStr) || !isDate(toStr)) return res.status(400).json({ error: "from/to dates (YYYY-MM-DD) are required." });
      const istStart = (d: string) => { const [y, m, dd] = d.split('-').map(Number); return Date.UTC(y, m - 1, dd, -5, -30, 0, 0); };
      const fromMs = istStart(fromStr), toMs = istStart(toStr) + 86400000 - 1;
      if (!(toMs > fromMs) || toMs - fromMs > 17 * 86400000) return res.status(400).json({ error: "Date window must be 1–16 days." });
      const { keyId, keySecret } = getRazorpayCredentials();
      if (!keyId || !keySecret) return res.status(503).json({ error: "Razorpay credentials are unavailable." });
      const authHeader = "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");
      const from = Math.floor(fromMs / 1000), to = Math.floor(toMs / 1000);
      const rows: any[] = [];
      let skip = 0;
      while (skip < 3000) {
        const rpRes = await fetch(`https://api.razorpay.com/v1/payments?from=${from}&to=${to}&count=100&skip=${skip}`, { headers: { Authorization: authHeader } });
        const rpBody: any = await rpRes.json().catch(() => ({}));
        if (!rpRes.ok) return res.status(rpRes.status || 502).json({ error: rpBody?.error?.description || "Razorpay lookup failed." });
        const items: any[] = Array.isArray(rpBody.items) ? rpBody.items : [];
        for (const p of items) {
          const notes = p?.notes || {};
          if (clean(p?.contact) !== mobile && clean(notes.mobile) !== mobile) continue;
          const refunded = isFullyRefunded(p);
          if (refunded) { try { await markRazorpayRefund(p, `helpdesk:${who.uid || 'main'}`); } catch (e: any) { console.warn('[Help Desk] refund mark notice:', e?.message || e); } }
          const payDoc = await dbAdmin.collection('payments').doc(String(p.id)).get();
          const pd: any = payDoc.exists ? payDoc.data() || {} : {};
          rows.push({
            refunded, amountRefunded: Number(p.amount_refunded || 0) / 100,
            paymentId: p.id || '', orderId: p.order_id || '', amount: Number(p.amount || 0) / 100,
            status: p.status || '', method: p.method || '',
            createdAt: p.created_at ? new Date(Number(p.created_at) * 1000).toISOString() : '',
            paymentType: notes.paymentType || (Number(p.amount) === 10000 ? 'renewal' : Number(p.amount) === 20000 ? 'registration' : ''),
            hcrsRecorded: payDoc.exists && pd.status === 'SUCCESS',
            hcrsStatus: pd.paymentStatus || pd.status || ''
          });
        }
        if (items.length < 100) break;
        skip += 100;
      }
      rows.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return res.json({ success: true, readOnly: true, mobile, from: fromStr, to: toStr, rows });
    } catch (err: any) {
      console.error("[Help Desk Payments] Error:", err?.message || err);
      return res.status(500).json({ error: "Help desk payment lookup failed." });
    }
  });

  // HELP DESK – member records for one mobile, with a safe KEEP recommendation (main admin only).
  // A record may be archived only if it has NO login account, NO receipts, NO payments, NO statement
  // forms and NO other sub-collections. Archive = copy to archivedMembers + remove from users (restorable).
  const helpdeskEvaluate = async (mobile: string) => {
    const clean = (v: any) => String(v || '').replace(/\D/g, '').slice(-10);
    const toIso = (v: any) => { try { const d = v?.toDate ? v.toDate() : v?.seconds ? new Date(v.seconds * 1000) : v ? new Date(v) : null; return d && !Number.isNaN(d.getTime()) ? d.toISOString() : ''; } catch { return ''; } };
    const usersSnap = await dbAdmin!.collection('users').get();
    const docs = usersSnap.docs.filter(d => { const x: any = d.data() || {}; return clean(x.mobile || x.phone || x.phoneNumber || x.mobileNumber) === mobile; });
    // The account a member reaches by typing their mobile number is <mobile>@hcrs.society.
    let mobileLoginUid = '';
    try { mobileLoginUid = (await admin.auth().getUserByEmail(`${mobile}@hcrs.society`)).uid; } catch { mobileLoginUid = ''; }
    const records: any[] = [];
    for (const d of docs) {
      const x: any = d.data() || {};
      const membershipId = String(x.membershipId || x.memberId || '');
      let hasLogin = false;
      try { await admin.auth().getUser(d.id); hasLogin = true; } catch { hasLogin = false; }
      const [receipts, subcols, payA, payB, claimsSnap] = await Promise.all([
        d.ref.collection('receipts').get(),
        d.ref.listCollections(),
        dbAdmin!.collection('payments').where('memberId', '==', d.id).limit(50).get(),
        membershipId ? dbAdmin!.collection('payments').where('membershipId', '==', membershipId).limit(50).get() : Promise.resolve(null as any),
        dbAdmin!.collection('claims').where('uid', '==', d.id).limit(50).get()
      ]);
      // Only payments linked to THIS record count; membership-ID matches are shared by all copies.
      const paymentIds = new Set<string>(payA.docs.map((p: any) => p.id));
      const sharedPayments = payB ? payB.docs.filter((p: any) => !paymentIds.has(p.id)).length : 0;
      const otherSubcols = subcols.map((c: any) => c.id).filter((id: string) => id !== 'receipts');
      const status = String(x.status || '').toLowerCase();
      const mobileLogin = !!mobileLoginUid && d.id === mobileLoginUid;
      const score = (mobileLogin ? 2000 : 0) + (hasLogin ? 1000 : 0) + receipts.size * 100 + paymentIds.size * 80 + claimsSnap.size * 50 + (status === 'active' ? 10 : 0) + (membershipId ? 1 : 0);
      records.push({
        uid: d.id, uidShort: d.id.slice(-6), name: x.name || x.fullName || '', membershipId, district: x.district || '', status,
        registrationDate: toIso(x.registrationDate || x.createdAt), renewalDate: toIso(x.renewalDate || x.lastRenewalDate), expiryDate: toIso(x.expiryDate),
        paymentId: x.paymentId || x.transactionId || '', hasLogin, mobileLogin, receipts: receipts.size, payments: paymentIds.size, sharedPayments, claims: claimsSnap.size,
        otherSubcollections: otherSubcols, score
      });
    }
    records.sort((a, b) => b.score - a.score || Date.parse(a.registrationDate || '9999-12-31') - Date.parse(b.registrationDate || '9999-12-31'));
    const hasData = (r: any) => r.receipts > 0 || r.payments > 0 || r.claims > 0 || r.otherSubcollections.length > 0;
    const loginRec = records.find(r => r.mobileLogin);
    // Data on one record but the mobile login opens another, empty one → must be merged, never archived.
    const mergeNeeded = records.length > 1 && !!loginRec && !hasData(loginRec) && records.some(r => !r.mobileLogin && hasData(r));
    const top = records[0], second = records[1];
    const decisive = records.length > 1 && !mergeNeeded && top.score > (second?.score || 0);
    const keepUid = decisive ? top.uid : '';
    const keepRec = records.find(r => r.uid === keepUid);
    records.forEach(r => {
      r.keep = r.uid === keepUid;
      // An extra record may carry another (non-mobile) login only when the KEEP record is the one the mobile login opens.
      const loginOk = !r.hasLogin || (!r.mobileLogin && !!keepRec?.mobileLogin);
      r.canArchive = records.length > 1 && !!keepUid && !r.keep && !r.mobileLogin && loginOk && !hasData(r);
      r.blockReason = r.keep || records.length < 2 ? '' : mergeNeeded ? 'merge' : !keepUid ? 'manual' : r.mobileLogin || !loginOk ? 'login' : hasData(r) ? 'linked-data' : '';
    });
    const archivedSnap = await dbAdmin!.collection('archivedMembers').where('mobile', '==', mobile).limit(20).get();
    const archived = archivedSnap.docs.filter(a => !(a.data() || {}).restoredAt).map(a => { const y: any = a.data() || {}; return { uid: a.id, name: y.data?.name || '', membershipId: y.data?.membershipId || '', archivedAt: toIso(y.archivedAt) }; });
    return { records, keepUid, mobileLoginUid, recommendation: records.length < 2 ? 'SINGLE' : mergeNeeded ? 'MERGE_NEEDED' : keepUid ? 'KEEP' : 'MANUAL_REVIEW', archived };
  };

  app.get(["/api/admin/helpdesk-records", "/admin/helpdesk-records"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "HCRS server database connection is unavailable." });
      const who = await getRequestIdentity(req);
      if (!who || !who.isMain) return res.status(403).json({ error: "Main admin access is required" });
      const mobile = String(req.query.mobile || '').replace(/\D/g, '').slice(-10);
      if (!/^\d{10}$/.test(mobile)) return res.status(400).json({ error: "A valid 10-digit mobile number is required." });
      return res.json({ success: true, readOnly: true, mobile, ...(await helpdeskEvaluate(mobile)) });
    } catch (err: any) {
      console.error("[Help Desk Records] Error:", err?.message || err);
      return res.status(500).json({ error: "Help desk record lookup failed." });
    }
  });

  app.post(["/api/admin/helpdesk-archive", "/admin/helpdesk-archive"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "HCRS server database connection is unavailable." });
      const who = await getRequestIdentity(req);
      if (!who || !who.isMain) return res.status(403).json({ error: "Main admin access is required" });
      const mobile = String(req.body?.mobile || '').replace(/\D/g, '').slice(-10);
      const archiveUid = String(req.body?.archiveUid || '').trim();
      if (!/^\d{10}$/.test(mobile) || !archiveUid) return res.status(400).json({ error: "Mobile and record are required." });
      // Re-check everything on the server at the moment of archiving.
      const ev = await helpdeskEvaluate(mobile);
      const rec = ev.records.find((r: any) => r.uid === archiveUid);
      if (!rec) return res.status(404).json({ error: "Record not found for this mobile." });
      if (!rec.canArchive) return res.status(409).json({ error: `This record cannot be archived safely (${rec.blockReason || 'not allowed'}).` });
      const keepRef = dbAdmin.collection('users').doc(ev.keepUid);
      const [keepSnap, srcSnap] = await Promise.all([keepRef.get(), dbAdmin.collection('users').doc(archiveUid).get()]);
      if (!keepSnap.exists || !srcSnap.exists) return res.status(409).json({ error: "Records changed; search again." });
      const batch = dbAdmin.batch();
      batch.set(dbAdmin.collection('archivedMembers').doc(archiveUid), {
        mobile, keepUid: ev.keepUid, data: srcSnap.data() || {}, reason: 'duplicate-same-mobile',
        archivedAt: admin.firestore.FieldValue.serverTimestamp(), archivedBy: who.uid, archivedByEmail: who.email || ''
      });
      batch.set(dbAdmin.collection('claimAuditLog').doc(), {
        action: 'member_archive_duplicate', mobile, archivedUid: archiveUid, keepUid: ev.keepUid,
        adminUid: who.uid, adminEmail: who.email || '', at: admin.firestore.FieldValue.serverTimestamp()
      });
      batch.delete(srcSnap.ref);
      await batch.commit();
      return res.json({ success: true, archivedUid: archiveUid, keepUid: ev.keepUid });
    } catch (err: any) {
      console.error("[Help Desk Archive] Error:", err?.message || err);
      return res.status(500).json({ error: "Archive failed; nothing was changed." });
    }
  });

  // Move statement forms from an extra record to the KEEP record (only the owner link `uid` changes).
  app.post(["/api/admin/helpdesk-move-claims", "/admin/helpdesk-move-claims"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "HCRS server database connection is unavailable." });
      const who = await getRequestIdentity(req);
      if (!who || !who.isMain) return res.status(403).json({ error: "Main admin access is required" });
      const mobile = String(req.body?.mobile || '').replace(/\D/g, '').slice(-10);
      const fromUid = String(req.body?.fromUid || '').trim();
      if (!/^\d{10}$/.test(mobile) || !fromUid) return res.status(400).json({ error: "Mobile and record are required." });
      const ev = await helpdeskEvaluate(mobile);
      const from = ev.records.find((r: any) => r.uid === fromUid);
      if (!from) return res.status(404).json({ error: "Record not found for this mobile." });
      if (!ev.keepUid || from.keep) return res.status(409).json({ error: "No clear KEEP record to move the forms to." });
      const claimsSnap = await dbAdmin.collection('claims').where('uid', '==', fromUid).get();
      if (claimsSnap.empty) return res.json({ success: true, moved: 0 });
      const ids = claimsSnap.docs.map(d => d.id);
      for (let i = 0; i < claimsSnap.docs.length; i += 400) {
        const batch = dbAdmin.batch();
        claimsSnap.docs.slice(i, i + 400).forEach(d => batch.update(d.ref, {
          uid: ev.keepUid, movedFromUid: fromUid, ownerMovedAt: admin.firestore.FieldValue.serverTimestamp(), ownerMovedBy: who.uid
        }));
        if (i === 0) batch.set(dbAdmin.collection('claimAuditLog').doc(), {
          action: 'claims_owner_moved', mobile, fromUid, toUid: ev.keepUid, claimIds: ids,
          adminUid: who.uid, adminEmail: who.email || '', at: admin.firestore.FieldValue.serverTimestamp()
        });
        await batch.commit();
      }
      return res.json({ success: true, moved: ids.length, toUid: ev.keepUid });
    } catch (err: any) {
      console.error("[Help Desk Move Claims] Error:", err?.message || err);
      return res.status(500).json({ error: "Moving forms failed." });
    }
  });

  // Manual renewal by the main admin (cash / transaction ID / online), with receipt + payment record.
  // New expiry: +1 year from the current expiry if still valid on the received date, else from the received date.
  app.post(["/api/admin/helpdesk-renew", "/admin/helpdesk-renew"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "HCRS server database connection is unavailable." });
      const who = await getRequestIdentity(req);
      if (!who || !who.isMain) return res.status(403).json({ error: "Main admin access is required" });
      const uid = String(req.body?.uid || '').trim();
      const mode = String(req.body?.mode || '').trim();
      const txnId = String(req.body?.txnId || '').trim().slice(0, 80);
      const receivedStr = String(req.body?.receivedDate || '').trim();
      const note = String(req.body?.note || '').trim().slice(0, 200);
      if (!uid) return res.status(400).json({ error: "Member is required." });
      if (!['cash', 'transaction', 'online'].includes(mode)) return res.status(400).json({ error: "Payment mode is required." });
      if (mode === 'transaction' && !txnId) return res.status(400).json({ error: "Transaction ID is required." });
      if (!/^\d{4}-\d{2}-\d{2}$/.test(receivedStr)) return res.status(400).json({ error: "Received date is required." });
      const [y, m, d] = receivedStr.split('-').map(Number);
      const received = new Date(Date.UTC(y, m - 1, d, 6, 30, 0)); // 12:00 IST
      if (received.getTime() > Date.now() + 86400000) return res.status(400).json({ error: "Received date cannot be in the future." });
      const userRef = dbAdmin.collection('users').doc(uid);
      const snap = await userRef.get();
      if (!snap.exists) return res.status(404).json({ error: "Member not found." });
      const u: any = snap.data() || {};
      const membershipId = String(u.membershipId || u.memberId || '').trim();
      if (!membershipId) return res.status(409).json({ error: "Member has no membership ID." });
      const toDate = (v: any) => { try { const x = v?.toDate ? v.toDate() : v?.seconds ? new Date(v.seconds * 1000) : v ? new Date(v) : null; return x && !Number.isNaN(x.getTime()) ? x : null; } catch { return null; } };
      const lastRenewal = toDate(u.renewalDate);
      if (lastRenewal && Math.abs(Date.now() - lastRenewal.getTime()) < 2 * 86400000 && req.body?.force !== true) {
        return res.status(409).json({ error: "RECENT_RENEWAL", message: "This member was renewed in the last 2 days." });
      }
      const curExpiry = toDate(u.expiryDate);
      const base = curExpiry && curExpiry.getTime() > received.getTime() ? curExpiry : received;
      const newExpiry = new Date(base); newExpiry.setFullYear(newExpiry.getFullYear() + 1);
      const refId = `MANUAL-${uid.slice(-6)}-${Date.now().toString(36).toUpperCase()}`;
      const receiptNo = `RCP-REN-M${Date.now().toString().slice(-7)}`;
      const methodLabel = mode === 'cash' ? 'Cash' : mode === 'online' ? 'Online payment' : 'Transaction';
      const transactionId = mode === 'transaction' ? txnId : (txnId || refId);
      const receivedIso = received.toISOString();
      const batch = dbAdmin.batch();
      batch.set(dbAdmin.collection('payments').doc(refId), {
        paymentId: refId, amount: 100, currency: 'INR', paymentType: 'renewal', memberId: uid, membershipId,
        mobile: String(u.mobile || '').replace(/\D/g, '').slice(-10), status: 'SUCCESS', paymentStatus: 'MANUAL_RENEWAL',
        paymentDate: receivedStr, paymentTime: receivedIso, method: methodLabel, transactionId, note,
        verifiedAt: admin.firestore.FieldValue.serverTimestamp(), source: 'main-admin-help-desk', recordedBy: who.uid, recordedByEmail: who.email || ''
      });
      batch.update(userRef, {
        status: 'active', isApproved: true, isPaid: true, renewalPending: false,
        renewalDate: admin.firestore.Timestamp.fromDate(received), renewalPaymentDate: receivedStr,
        renewalApprovedAt: admin.firestore.FieldValue.serverTimestamp(), renewalTransactionId: transactionId,
        expiryDate: admin.firestore.Timestamp.fromDate(newExpiry), issueDate: admin.firestore.FieldValue.serverTimestamp(),
        paymentAmount: 100, paymentMethod: methodLabel, paymentStatus: 'MANUAL_RENEWAL', receiptNumber: receiptNo
      });
      batch.set(userRef.collection('receipts').doc(refId), {
        receiptNo, receiptType: 'Membership Renewal', receiptLabel: 'Membership Renewal Receipt', amount: 100,
        paymentId: refId, transactionId, paymentTime: receivedIso, paymentMethod: methodLabel, paymentStatus: 'MANUAL_RENEWAL',
        status: 'Paid', paymentDate: receivedStr, createdAt: admin.firestore.FieldValue.serverTimestamp(), memberId: membershipId,
        source: 'main-admin-help-desk', note
      });
      batch.set(dbAdmin.collection('claimAuditLog').doc(), {
        action: 'manual_renewal', memberUid: uid, membershipId, mode, transactionId, receivedDate: receivedStr,
        oldExpiry: curExpiry ? curExpiry.toISOString() : '', newExpiry: newExpiry.toISOString(), receiptNo,
        adminUid: who.uid, adminEmail: who.email || '', at: admin.firestore.FieldValue.serverTimestamp()
      });
      await batch.commit();
      membersMemoryCache = null;
      return res.json({ success: true, receiptNo, newExpiry: newExpiry.toISOString() });
    } catch (err: any) {
      console.error("[Help Desk Renew] Error:", err?.message || err);
      return res.status(500).json({ error: "Renewal failed; nothing was changed." });
    }
  });

  // Set a new 6-digit password on the account the member reaches with their mobile number.
  app.post(["/api/admin/helpdesk-set-password", "/admin/helpdesk-set-password"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "HCRS server database connection is unavailable." });
      const who = await getRequestIdentity(req);
      if (!who || !who.isMain) return res.status(403).json({ error: "Main admin access is required" });
      const mobile = String(req.body?.mobile || '').replace(/\D/g, '').slice(-10);
      const newPassword = String(req.body?.newPassword || '');
      if (!/^\d{10}$/.test(mobile)) return res.status(400).json({ error: "Valid mobile is required." });
      if (!/^\d{6}$/.test(newPassword)) return res.status(400).json({ error: "Password must be exactly 6 digits." });
      let authUid = '';
      try { authUid = (await admin.auth().getUserByEmail(`${mobile}@hcrs.society`)).uid; } catch { authUid = ''; }
      if (!authUid) return res.status(404).json({ error: "No mobile login account exists for this number." });
      await admin.auth().updateUser(authUid, { password: newPassword });
      // Keep the member record in step, the same way the existing "Forgot password" reset does.
      const memberRef = dbAdmin.collection('users').doc(authUid);
      if ((await memberRef.get()).exists) {
        await memberRef.set({ pin: newPassword, mustChangePassword: false, pinResetRequested: false, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
      }
      membersMemoryCache = null;
      await dbAdmin.collection('claimAuditLog').add({
        action: 'member_password_set_by_admin', mobile, authUid, adminUid: who.uid, adminEmail: who.email || '',
        at: admin.firestore.FieldValue.serverTimestamp()
      });
      return res.json({ success: true });
    } catch (err: any) {
      console.error("[Help Desk Set Password] Error:", err?.message || err);
      return res.status(500).json({ error: "Password change failed." });
    }
  });

  app.post(["/api/admin/helpdesk-restore", "/admin/helpdesk-restore"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "HCRS server database connection is unavailable." });
      const who = await getRequestIdentity(req);
      if (!who || !who.isMain) return res.status(403).json({ error: "Main admin access is required" });
      const uid = String(req.body?.uid || '').trim();
      if (!uid) return res.status(400).json({ error: "Record is required." });
      const arcRef = dbAdmin.collection('archivedMembers').doc(uid);
      const [arc, live] = await Promise.all([arcRef.get(), dbAdmin.collection('users').doc(uid).get()]);
      if (!arc.exists || (arc.data() || {}).restoredAt) return res.status(404).json({ error: "Archived record not found." });
      if (live.exists) return res.status(409).json({ error: "A live record with this ID already exists." });
      const batch = dbAdmin.batch();
      batch.set(dbAdmin.collection('users').doc(uid), (arc.data() || {}).data || {});
      batch.set(arcRef, { restoredAt: admin.firestore.FieldValue.serverTimestamp(), restoredBy: who.uid }, { merge: true });
      batch.set(dbAdmin.collection('claimAuditLog').doc(), {
        action: 'member_restore_archived', restoredUid: uid, adminUid: who.uid, adminEmail: who.email || '', at: admin.firestore.FieldValue.serverTimestamp()
      });
      await batch.commit();
      return res.json({ success: true, restoredUid: uid });
    } catch (err: any) {
      console.error("[Help Desk Restore] Error:", err?.message || err);
      return res.status(500).json({ error: "Restore failed; nothing was changed." });
    }
  });

  // READ-ONLY DAILY PAYMENT EXCEPTIONS: find every captured Razorpay payment whose
  // HCRS payment record/member activation is missing or inconsistent.
  app.get(["/api/admin/payment-exceptions", "/admin/payment-exceptions"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "Payment database is unavailable" });
      const authorization = String(req.headers.authorization || '');
      const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      if (!token) return res.status(401).json({ error: "Admin authentication is required" });
      const decoded = await admin.auth().verifyIdToken(token);
      const requester = await dbAdmin.collection('users').doc(decoded.uid).get();
      const requesterData = requester.exists ? requester.data() || {} : {};
      const requesterEmail = String(decoded.email || '').toLowerCase();
      if (!(requesterEmail === 'hcrskerala@gmail.com' || requesterData.isAdmin === true || requesterData.role === 'admin')) {
        return res.status(403).json({ error: "Admin access is required" });
      }

      const dateParam = String(req.query.date || '').trim();
      const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Kolkata', year:'numeric', month:'2-digit', day:'2-digit' }).format(new Date());
      const [year, month, day] = targetDate.split('-').map(Number);
      const startMs = Date.UTC(year, month - 1, day, -5, -30, 0, 0);
      const endMs = startMs + 86400000;
      const from = Math.floor(startMs / 1000), to = Math.floor((endMs - 1) / 1000);
      const { keyId, keySecret } = getRazorpayCredentials();
      if (!keyId || !keySecret) return res.status(503).json({ error:"Razorpay credentials are unavailable." });
      const authHeader = "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");
      const usersSnap = await dbAdmin.collection('users').get();
      const cleanMobile = (v:any) => String(v || '').replace(/\D/g,'').slice(-10);
      // Firestore document ID is authoritative. Some legacy profiles contain a
      // stale `uid` field; never allow it to overwrite the actual document ID.
      const users = usersSnap.docs.map(d => ({ ...(d.data() || {}), uid:d.id } as any));
      const isGenuineMember = (u:any) => Boolean(u && String(u.membershipId || u.memberId || '').trim() && String(u.name || u.fullName || '').trim().toLowerCase() !== 'member');
      const byUid = new Map(users.map((u:any) => [u.uid, u]));
      const byMembership = new Map(users.filter((u:any)=>u.membershipId || u.memberId).map((u:any)=>[String(u.membershipId || u.memberId),u]));
      const byMobile = new Map<string, any>();
      for (const user of users) {
        const mobile = cleanMobile(user.mobile);
        if (!mobile) continue;
        const current = byMobile.get(mobile);
        if (!current || (!isGenuineMember(current) && isGenuineMember(user))) byMobile.set(mobile, user);
      }
      const rows:any[] = [];
      let skip=0;
      while(skip<1000){
        const rpRes=await fetch(`https://api.razorpay.com/v1/payments?from=${from}&to=${to}&count=100&skip=${skip}`,{headers:{Authorization:authHeader}});
        const body:any=await rpRes.json().catch(()=>({}));
        if(!rpRes.ok) return res.status(rpRes.status||502).json({error:body?.error?.description||"Razorpay lookup failed"});
        const items:any[]=Array.isArray(body.items)?body.items:[];
        for(const p of items){
          if(String(p.status)!=='captured') continue;
          let order:any=null;
          if(p.order_id){ try { const o=await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(p.order_id)}`,{headers:{Authorization:authHeader}}); if(o.ok) order=await o.json(); } catch(_){} }
          const notes=order?.notes||p.notes||{};
          const noteUid=String(notes.memberId||'').trim();
          const noteMobile=cleanMobile(notes.mobile);
          const directMember:any=byUid.get(noteUid)||byMembership.get(noteUid);
          const mobileMember:any=byMobile.get(noteMobile);
          const member:any=isGenuineMember(directMember)?directMember:(isGenuineMember(mobileMember)?mobileMember:(directMember||mobileMember));
          const payDoc=await dbAdmin.collection('payments').doc(String(p.id)).get();
          const payData:any=payDoc.exists?payDoc.data()||{}:{};
          const recorded=payDoc.exists && payData.status==='SUCCESS';
          const paymentType=String(notes.paymentType||'') || (Number(p.amount)===10000?'renewal':Number(p.amount)===20000?'registration':'');
          const expiry=member?.expiryDate?.toDate?member.expiryDate.toDate():(member?.expiryDate?new Date(member.expiryDate):null);
          const validExpiry=expiry instanceof Date&&!Number.isNaN(expiry.getTime())&&expiry.getTime()>Date.now();
          const active=Boolean(member)&&String(member.status||'').toLowerCase()==='active'&&member.renewalPending!==true&&validExpiry;
          const capturedAt=p.created_at?new Date(Number(p.created_at)*1000):null;
          const expectedExpiry=capturedAt instanceof Date&&!Number.isNaN(capturedAt.getTime())?new Date(capturedAt):null;
          if(expectedExpiry) expectedExpiry.setFullYear(expectedExpiry.getFullYear()+1);
          const renewalDate=member?.renewalDate?.toDate?member.renewalDate.toDate():(member?.renewalDate?new Date(member.renewalDate):null);
          const transactionMatches=Boolean(member)&&[member.paymentId,member.transactionId,member.renewalTransactionId].some(v=>String(v||'')===String(p.id||''));
          const renewalApplied=paymentType!=='renewal'||Boolean(
            active&&transactionMatches&&
            renewalDate instanceof Date&&!Number.isNaN(renewalDate.getTime())&&
            capturedAt instanceof Date&&!Number.isNaN(capturedAt.getTime())&&
            Math.abs(renewalDate.getTime()-capturedAt.getTime())<=24*60*60*1000&&
            expectedExpiry&&expiry instanceof Date&&!Number.isNaN(expiry.getTime())&&
            expiry.getTime()>=expectedExpiry.getTime()-60000
          );
          let receiptSaved=false;
          if(member?.uid&&recorded){
            const receiptsRef=dbAdmin.collection('users').doc(member.uid).collection('receipts');
            const [deterministicReceipt,paymentReceipt,transactionReceipt]=await Promise.all([
              receiptsRef.doc(getRazorpayReceiptDocumentId(String(p.id||''))).get(),
              receiptsRef.where('paymentId','==',String(p.id||'')).limit(1).get(),
              receiptsRef.where('transactionId','==',String(p.id||'')).limit(1).get()
            ]);
            receiptSaved=deterministicReceipt.exists||!paymentReceipt.empty||!transactionReceipt.empty;
          }
          let result='OK';
          if(!member) result='Captured — Member not resolved';
          else if(!recorded) result='Captured — HCRS record missing';
          else if(paymentType==='renewal'&&!renewalApplied) result='Captured — Renewal needs repair';
          else if(paymentType==='registration'&&!active) result='Captured — Registration activation mismatch';
          else if(!receiptSaved) result='Captured — Receipt missing';
          if(result!=='OK') rows.push({paymentId:p.id||'',orderId:p.order_id||'',amount:Number(p.amount||0)/100,createdAt:p.created_at?new Date(Number(p.created_at)*1000).toISOString():'',method:p.method||'',paymentType,memberUid:member?.uid||'',membershipId:member?.membershipId||member?.memberId||'',memberName:member?.name||member?.fullName||'',mobile:cleanMobile(member?.mobile)||noteMobile,hcrsPaymentRecorded:recorded,hcrsPaymentStatus:payData.paymentStatus||payData.status||'',memberStatus:member?.status||'',renewalPending:member?.renewalPending===true,expiryDate:expiry instanceof Date&&!Number.isNaN(expiry.getTime())?expiry.toISOString():'',result});
        }
        if(items.length<100) break; skip+=100;
      }
      rows.sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt));
      const categories=rows.reduce((summary:any,row:any)=>{
        const key=String(row.result||'Unknown');
        summary[key]=(summary[key]||0)+1;
        return summary;
      },{});
      return res.json({success:true,readOnly:true,date:targetDate,totalExceptions:rows.length,categories,rows});
    } catch(err:any){
      console.error("[Payment Exceptions] Error:",err?.message||err);
      return res.status(500).json({error:"Failed to run payment exceptions audit"});
    }
  });

  // ADMIN PAYMENT RECOVERY: two-step recovery for captured Razorpay payments.
  // verify mode is read-only. repair mode writes only after a fresh Razorpay captured/amount/member check.
  app.post(["/api/admin/payment-recovery", "/admin/payment-recovery"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error:"Payment database is unavailable" });
      const authorization=String(req.headers.authorization||'');
      const token=authorization.startsWith('Bearer ')?authorization.slice(7):'';
      if(!token) return res.status(401).json({error:"Admin authentication is required"});
      const decoded=await admin.auth().verifyIdToken(token);
      const requester=await dbAdmin.collection('users').doc(decoded.uid).get();
      const rd:any=requester.exists?requester.data()||{}:{};
      const email=String(decoded.email||'').toLowerCase();
      if(!(email==='hcrskerala@gmail.com'||rd.isAdmin===true||rd.role==='admin')) return res.status(403).json({error:"Admin access is required"});

      const paymentId=String(req.body?.paymentId||'').trim();
      const action=String(req.body?.action||'verify');
      if(!/^pay_[A-Za-z0-9]+$/.test(paymentId)) return res.status(400).json({error:"Invalid Razorpay payment ID"});
      if(!['verify','repair'].includes(action)) return res.status(400).json({error:"Invalid recovery action"});

      const {keyId,keySecret}=getRazorpayCredentials();
      if(!keyId||!keySecret) return res.status(503).json({error:"Razorpay credentials are unavailable"});
      const authHeader="Basic "+Buffer.from(`${keyId}:${keySecret}`).toString("base64");
      const pRes=await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,{headers:{Authorization:authHeader}});
      const payment:any=await pRes.json().catch(()=>({}));
      if(!pRes.ok) return res.status(pRes.status||502).json({error:payment?.error?.description||"Razorpay payment lookup failed"});
      if(String(payment.status)!=='captured') return res.status(409).json({error:`Payment is not captured (status: ${payment.status||'unknown'})`});
      if(!payment.order_id) return res.status(409).json({error:"Captured payment has no Razorpay order ID; manual review required"});

      const oRes=await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(payment.order_id)}`,{headers:{Authorization:authHeader}});
      const order:any=oRes.ok?await oRes.json():null;
      if(!order) return res.status(409).json({error:"Razorpay order could not be verified"});
      const notes=order.notes||payment.notes||{};
      const amountINR=Number(payment.amount||0)/100;
      const paymentType=String(notes.paymentType||'')||(Number(payment.amount)===10000?'renewal':Number(payment.amount)===20000?'registration':'');
      const expectedAmount=paymentType==='renewal'?100:paymentType==='registration'?200:0;
      if(!expectedAmount||amountINR!==expectedAmount) return res.status(409).json({error:`Payment amount/type cannot be safely resolved (₹${amountINR}, ${paymentType||'unknown'})`});

      const clean=(v:any)=>String(v||'').replace(/\D/g,'').slice(-10);
      const usersSnap=await dbAdmin.collection('users').get();
      // Firestore document ID is authoritative for the record we repair.
      const users=usersSnap.docs.map(d=>({...(d.data()||{}),uid:d.id} as any));
      const noteMember=String(notes.memberId||'').trim(), noteMobile=clean(notes.mobile);
      const isGenuineMember=(u:any)=>Boolean(u&&String(u.membershipId||u.memberId||'').trim()&&String(u.name||u.fullName||'').trim().toLowerCase()!=='member');
      const directMember:any=users.find((u:any)=>u.uid===noteMember)||users.find((u:any)=>String(u.membershipId||u.memberId||'')===noteMember);
      const mobileMembers=users.filter((u:any)=>noteMobile&&clean(u.mobile)===noteMobile);
      const mobileMember:any=mobileMembers.find(isGenuineMember)||mobileMembers[0];
      let member:any=isGenuineMember(directMember)?directMember:(isGenuineMember(mobileMember)?mobileMember:(directMember||mobileMember));
      if(!member) return res.status(409).json({error:"Member could not be safely resolved from Razorpay order notes; manual review required"});
      // Duplicate records on one mobile: always apply the payment to the KEEP record
      // (mobile login + most receipts/payments/forms), never to an empty extra copy.
      let keepNote='';
      try {
        const memberMobile=clean(member.mobile||member.phone||noteMobile);
        if(/^\d{10}$/.test(memberMobile)){
          const ev:any=await helpdeskEvaluate(memberMobile);
          if(ev.records?.length>1){
            if(!ev.keepUid) return res.status(409).json({error:"This mobile has duplicate records and the record to keep is not clear (manual review / merge needed). Check the Help Desk records first."});
            if(ev.keepUid!==member.uid){
              const keepUser=users.find((u:any)=>u.uid===ev.keepUid);
              if(keepUser){ keepNote=`Payment moved from duplicate ${member.membershipId||member.uid} to KEEP record`; member=keepUser; }
            }
          }
        }
      } catch(keepErr:any){ console.warn('[Payment Recovery] KEEP resolution notice:', keepErr?.message||keepErr); }

      const payRef=dbAdmin.collection('payments').doc(paymentId);
      const existing=await payRef.get();
      const existingData:any=existing.exists?existing.data()||{}:{};
      const expiry=member.expiryDate?.toDate?member.expiryDate.toDate():(member.expiryDate?new Date(member.expiryDate):null);
      const details={paymentId,orderId:payment.order_id,amount:amountINR,paymentType,method:payment.method||'',captured:true,memberUid:member.uid,membershipId:member.membershipId||member.memberId||'',memberName:member.name||member.fullName||'',mobile:clean(member.mobile),hcrsPaymentRecorded:existing.exists&&existingData.status==='SUCCESS',keepNote,memberStatus:member.status||'',renewalPending:member.renewalPending===true,expiryDate:expiry instanceof Date&&!Number.isNaN(expiry.getTime())?expiry.toISOString():''};
      if(action==='verify') return res.json({success:true,verified:true,readOnly:true,details});

      const capturedAtCandidate=payment.created_at?new Date(Number(payment.created_at)*1000):new Date();
      const capturedAt=Number.isNaN(capturedAtCandidate.getTime())?new Date():capturedAtCandidate;
      const newExpiry=new Date(capturedAt); newExpiry.setFullYear(newExpiry.getFullYear()+1);
      const memberExpiry=expiry instanceof Date&&!Number.isNaN(expiry.getTime())?expiry:null;
      const renewalDateValue=member.renewalDate?.toDate?member.renewalDate.toDate():(member.renewalDate?new Date(member.renewalDate):null);
      const memberTransactionMatches=[member.paymentId,member.transactionId,member.renewalTransactionId].some(v=>String(v||'')===paymentId);
      const memberRecoveryComplete=String(member.status||'').toLowerCase()==='active'
        && member.renewalPending!==true
        && memberTransactionMatches
        && memberExpiry instanceof Date
        && memberExpiry.getTime()>=newExpiry.getTime()-60000
        && (paymentType!=='renewal'||(renewalDateValue instanceof Date&&!Number.isNaN(renewalDateValue.getTime())));

      const userRef=dbAdmin.collection('users').doc(member.uid);
      const receiptsRef=userRef.collection('receipts');
      const deterministicReceiptRef=receiptsRef.doc(getRazorpayReceiptDocumentId(paymentId));
      const [deterministicReceipt, paymentReceipt, transactionReceipt]=await Promise.all([
        deterministicReceiptRef.get(),
        receiptsRef.where('paymentId','==',paymentId).limit(1).get(),
        receiptsRef.where('transactionId','==',paymentId).limit(1).get()
      ]);
      const receiptRecoveryComplete=deterministicReceipt.exists||!paymentReceipt.empty||!transactionReceipt.empty;

      // A payment recovery marker is not sufficient: only stop when the member
      // status, transaction, renewal date, expiry date and receipt are all correct.
      if(existing.exists&&existingData.status==='SUCCESS'&&existingData.recoveryCompleted===true&&memberRecoveryComplete&&receiptRecoveryComplete) return res.json({success:true,repaired:true,alreadyRecovered:true,details});

      const now=new Date();
      const receiptNo=`RCP-REC-${paymentId.slice(-8).toUpperCase()}`;
      const batch=dbAdmin.batch();
      batch.set(payRef,{paymentId,orderId:payment.order_id,amount:amountINR,currency:payment.currency||'INR',paymentType,memberId:member.uid,membershipId:member.membershipId||member.memberId||'',name:member.name||member.fullName||'',mobile:clean(member.mobile),status:'SUCCESS',paymentStatus:'PAYMENT_RECOVERED',paymentDate:payment.created_at?new Date(Number(payment.created_at)*1000).toISOString().split('T')[0]:now.toISOString().split('T')[0],paymentTime:payment.created_at?new Date(Number(payment.created_at)*1000).toISOString():now.toISOString(),method:payment.method||'Razorpay',source:'admin-recovery',recoveryCompleted:true,recoveredAt:admin.firestore.FieldValue.serverTimestamp(),recoveredBy:decoded.uid},{merge:true});
      const userUpdate:any={status:'active',isApproved:true,isPaid:true,renewalPending:false,paymentAmount:amountINR,paymentId,orderId:payment.order_id,transactionId:paymentId,paymentMethod:'Razorpay',expiryDate:admin.firestore.Timestamp.fromDate(newExpiry),paymentVerifiedAt:admin.firestore.FieldValue.serverTimestamp()};
      if(paymentType==='renewal') Object.assign(userUpdate,{renewalTransactionId:paymentId,renewalDate:admin.firestore.Timestamp.fromDate(capturedAt),renewalApprovedAt:admin.firestore.FieldValue.serverTimestamp(),renewalPaymentDate:capturedAt.toISOString().split('T')[0],paymentStatus:'RENEWAL_RECOVERED',issueDate:admin.firestore.FieldValue.serverTimestamp(),receiptNumber:receiptNo});
      else Object.assign(userUpdate,{paymentStatus:'PAYMENT_RECOVERED',registrationDate:member.registrationDate||admin.firestore.FieldValue.serverTimestamp(),receiptNumber:receiptNo});
      if(!memberRecoveryComplete) batch.update(userRef,userUpdate);
      if(!receiptRecoveryComplete) batch.set(deterministicReceiptRef,{receiptNo:memberRecoveryComplete&&member.receiptNumber?member.receiptNumber:receiptNo,receiptType:paymentType==='renewal'?'Membership Renewal':'Membership Fee',receiptLabel:paymentType==='renewal'?'Membership Renewal Receipt':'Membership Registration Receipt',amount:amountINR,paymentId,orderId:payment.order_id,transactionId:paymentId,paymentTime:capturedAt.toISOString(),paymentMethod:'Razorpay',paymentStatus:paymentType==='renewal'?'RENEWAL_RECOVERED':'PAYMENT_RECOVERED',status:'Paid',paymentDate:capturedAt.toISOString().split('T')[0],createdAt:admin.firestore.FieldValue.serverTimestamp(),memberId:member.membershipId||member.memberId||member.uid,source:'admin-recovery'},{merge:true});
      await batch.commit();
      return res.json({success:true,repaired:true,alreadyRecovered:false,details:{...details,newExpiryDate:newExpiry.toISOString(),receiptNumber:receiptNo}});
    } catch(err:any){
      console.error("[Payment Recovery] Error:",err?.message||err);
      return res.status(500).json({error:"Failed to verify or repair payment"});
    }
  });

  // READ-ONLY SECURITY AUDIT: accounts created today via the former login fallback.
  // This endpoint never writes to Firebase Auth or Firestore.
  app.get(["/api/admin/security-audit", "/admin/security-audit"], async (req, res) => {
    try {
      if (!dbAdmin) return res.status(503).json({ error: "Audit database is unavailable" });
      const authorization = String(req.headers.authorization || '');
      const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
      if (!token) return res.status(401).json({ error: "Admin authentication is required" });
      const decoded = await admin.auth().verifyIdToken(token);
      const requester = await dbAdmin.collection('users').doc(decoded.uid).get();
      const requesterData = requester.exists ? requester.data() || {} : {};
      const requesterEmail = String(decoded.email || '').toLowerCase();
      const isAllowed = requesterEmail === 'hcrskerala@gmail.com' || requesterData.isAdmin === true || requesterData.role === 'admin';
      if (!isAllowed) return res.status(403).json({ error: "Admin access is required" });

      const dateParam = String(req.query.date || '').trim();
      const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month:'2-digit', day:'2-digit' }).format(new Date());
      const [year, month, day] = targetDate.split('-').map(Number);
      const startMs = Date.UTC(year, month - 1, day, -5, -30, 0, 0); // 00:00 IST
      const endMs = startMs + 24 * 60 * 60 * 1000;

      const usersSnap = await dbAdmin.collection('users').get();
      const docs = usersSnap.docs.map(d => ({ id: d.id, ...(d.data() || {}) } as any));
      const byMobile = new Map<string, any[]>();
      const cleanMobile = (v: any) => String(v || '').replace(/\D/g, '').slice(-10);
      for (const d of docs) { const m = cleanMobile(d.mobile); if (m) byMobile.set(m, [...(byMobile.get(m) || []), d]); }

      const rows: any[] = [];
      let pageToken: string | undefined = undefined;
      do {
        const page = await admin.auth().listUsers(1000, pageToken);
        for (const au of page.users) {
          const createdMs = Date.parse(au.metadata.creationTime || '');
          if (!Number.isFinite(createdMs) || createdMs < startMs || createdMs >= endMs) continue;
          const email = String(au.email || '').toLowerCase();
          const emailMobile = cleanMobile(email.split('@')[0]?.split('_p')[0]);
          const authDoc: any = docs.find(d => d.id === au.uid);
          const m = cleanMobile(authDoc?.mobile) || emailMobile;
          const matches = m ? (byMobile.get(m) || []) : [];
          // Accept every historical/current HCRS member-ID format. The mobile match is the primary
          // identity link; a non-placeholder name + any real member ID is genuine membership evidence.
          const genuine = matches.find(d => {
            const memberId = String(d.membershipId || d.memberId || '').trim();
            const memberName = String(d.name || d.fullName || '').trim();
            return Boolean(memberId && memberName && memberName.toLowerCase() !== 'member');
          });
          const fallback = matches.find(d => String(d.name || '').trim().toLowerCase() === 'member' && !String(d.membershipId || d.memberId || '').trim() && d.role === 'member' && d.status === 'active' && d.isApproved === true && d.isPaid === true);
          const invalidMobile = Boolean(m && !/^\d{10}$/.test(m));
          let classification = 'Needs review';
          let reason = 'Auth account was created on the selected date; membership evidence is ambiguous.';
          if (genuine) { classification = 'Legitimate member auth created today'; reason = 'Matching registered member record with Member ID exists for this mobile.'; }
          else if (fallback || (authDoc && String(authDoc.name || '').trim().toLowerCase() === 'member' && !String(authDoc.membershipId || authDoc.memberId || '').trim())) { classification = 'Likely unauthorized fallback'; reason = 'Matches the former fallback profile signature and no registered member record with Member ID was found.'; }
          if (invalidMobile && !genuine) { classification = 'Likely unauthorized fallback'; reason = 'Invalid/non-10-digit mobile identity and no registered member record was found.'; }
          rows.push({ uid: au.uid, authEmail: au.email || '', authCreatedAt: au.metadata.creationTime || '', mobile: m, name: genuine?.name || genuine?.fullName || authDoc?.name || '', membershipId: genuine?.membershipId || genuine?.memberId || authDoc?.membershipId || authDoc?.memberId || '', classification, reason });
        }
        pageToken = page.pageToken;
      } while (pageToken);
      rows.sort((a,b) => Date.parse(b.authCreatedAt) - Date.parse(a.authCreatedAt));
      return res.json({ success: true, readOnly: true, date: targetDate, timezone: 'Asia/Kolkata', rows });
    } catch (err: any) {
      console.error("[Security Audit API] Error:", err?.message || err);
      return res.status(500).json({ error: "Failed to run read-only security audit" });
    }
  });

  // ============================================================================
  // MEMBER PIN / PASSWORD RESET ENDPOINT
  // Allows registered members or operators/admins to reset PIN to default 123456
  // ============================================================================
  // TODO(security): replace with /api/forgot-password + /api/reset-pin-with-token once the login screen
  // and reset page use them and the email service (BREVO_API_KEY, MAIL_FROM_EMAIL) is configured.
  app.post(["/api/reset-member-pin", "/reset-member-pin"], async (req, res) => {
    try {
      const { mobile, email } = req.body || {};
      const cleanMobile = String(mobile || '').replace(/\D/g, '').slice(-10);
      const cleanEmail = String(email || '').toLowerCase().trim();

      if (!cleanMobile && !cleanEmail) {
        return res.status(400).json({ error: "മൊബൈൽ നമ്പർ അല്ലെങ്കിൽ ഇമെയിൽ നൽകുക. (Mobile number or email required)" });
      }

      let matchedDocIds: string[] = [];

      // Query candidate docs using clientDb (which has direct Firestore access and adheres to rules)
      const usersRef = collection(clientDb, 'users');

      if (cleanMobile) {
        const mobileVariations = [
          cleanMobile,
          `+91${cleanMobile}`,
          `91${cleanMobile}`,
          `0${cleanMobile}`,
          `+91 ${cleanMobile}`
        ];
        try {
          const snap = await getDocs(query(usersRef, where('mobile', 'in', mobileVariations), limit(5)));
          snap.docs.forEach(d => matchedDocIds.push(d.id));
        } catch (e) {}

        if (matchedDocIds.length === 0) {
          const directIds = [cleanMobile, `life_${cleanMobile}`, `offline_${cleanMobile}`, `hcrs_imp_${cleanMobile}`];
          for (const dId of directIds) {
            try {
              const dSnap = await getDoc(doc(clientDb, 'users', dId));
              if (dSnap.exists()) {
                matchedDocIds.push(dSnap.id);
                break;
              }
            } catch (e) {}
          }
        }
      }

      if (matchedDocIds.length === 0 && cleanEmail) {
        try {
          const snap = await getDocs(query(usersRef, where('email', '==', cleanEmail), limit(5)));
          snap.docs.forEach(d => matchedDocIds.push(d.id));
        } catch (e) {}
      }

      if (matchedDocIds.length === 0) {
        return res.status(404).json({ error: "ഈ മൊബൈൽ നമ്പർ / ഇമെയിലിൽ രജിസ്റ്റർ ചെയ്ത അക്കൗണ്ട് കണ്ടെത്തിയില്ല. (Account not found with this mobile or email)" });
      }

      // Reset PIN to 123456 and flag mustChangePassword: true via clientDb
      let updateCount = 0;
      for (const dId of matchedDocIds) {
        try {
          await updateDoc(doc(clientDb, 'users', dId), {
            pin: '123456',
            mustChangePassword: true,
            pinResetRequested: true
          });
          updateCount++;
        } catch (updErr) {
          console.warn(`[PIN Reset] clientDb update failed for ${dId}, trying admin:`, updErr);
          if (dbAdmin) {
            try {
              await dbAdmin.collection('users').doc(dId).update({
                pin: '123456',
                mustChangePassword: true,
                pinResetRequested: true
              });
              updateCount++;
            } catch (admErr) {}
          }
        }
      }

      // Invalidate memory cache so next lookup retrieves fresh PIN
      membersMemoryCache = null;

      console.log(`[PIN Reset] Successfully reset PIN to 123456 for ${cleanMobile || cleanEmail} (${updateCount} records updated)`);

      return res.json({
        success: true,
        message: "പാസ്‌വേഡ് 123456 ആയി റീസെറ്റ് ചെയ്തു! ഇനി 123456 നൽകി ലോഗിൻ ചെയ്യുക.",
        resetPin: "123456",
        mobile: cleanMobile
      });
    } catch (err: any) {
      console.error("PIN reset error:", err);
      return res.status(500).json({ error: err.message || "Failed to reset password" });
    }
  });

  // ============================================================================
  // ADMIN MEMBER APPROVAL ENDPOINTS (Direct Server-Side Firestore Updates)
  // Bypasses any client rule mismatches and ensures instant, robust approval
  // ============================================================================
  app.post(["/api/admin/approve-member", "/admin/approve-member"], async (req, res) => {
    try {
      const { uid, membershipId, district, assemblyConstituency, serialNo, mobile } = req.body || {};
      if (!uid) {
        return res.status(400).json({ error: "Exact member UID is required" });
      }

      if (!dbAdmin) {
        return res.status(503).json({ success: false, error: "Membership approval persistence is unavailable" });
      }

      try {
        const userRef = dbAdmin.collection('users').doc(uid);
        const totalsRef = dbAdmin.collection('system').doc('totals');
        let finalId = '';

        await dbAdmin.runTransaction(async transaction => {
          const userSnap = await transaction.get(userRef);
          if (!userSnap.exists) throw new Error('Member document not found');
          const existingData = userSnap.data() || {};
          const distCode = (district || existingData.district || 'MLP').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'MLP';
          const assemblyCode = (assemblyConstituency || existingData.assemblyConstituency || '001').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || '001';
          const candidateId = String(membershipId || existingData.membershipId || '');
          let allocatedSerial = Number(serialNo || existingData.serialNo || 0);

          if (candidateId.startsWith('KL/') || candidateId.startsWith('HCRS-')) {
            finalId = candidateId;
          } else {
            const totalsSnap = await transaction.get(totalsRef);
            allocatedSerial = Number(totalsSnap.data()?.count || 1000) + 1;
            finalId = `KL/${distCode}/${assemblyCode}/${allocatedSerial}`;
            transaction.set(totalsRef, { count: allocatedSerial }, { merge: true });
          }

          const expiry = new Date();
          expiry.setFullYear(expiry.getFullYear() + 1);
          const updateData: any = {
            status: 'active',
            isApproved: true,
            membershipId: finalId,
            serialNo: allocatedSerial || existingData.serialNo,
            expiryDate: admin.firestore.Timestamp.fromDate(expiry),
            issueDate: admin.firestore.FieldValue.serverTimestamp(),
            waStatus: 'Sent',
            stateCode: 'KL',
            districtCode: distCode,
            constituencyCode: assemblyCode,
            renewalPending: false,
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          };
          if (!existingData.registrationDate) {
            updateData.registrationDate = admin.firestore.FieldValue.serverTimestamp();
          }
          transaction.set(userRef, updateData, { merge: true });
        });

        return res.json({
          success: true,
          uid,
          membershipId: finalId,
          status: 'active',
          isApproved: true
        });
      } catch (dbErr: any) {
        console.warn("[Admin Approval API Notice - falling back to client Firestore]:", dbErr?.message || dbErr);
        return res.status(500).json({ success: false, error: "Failed to persist member approval" });
      }
    } catch (err: any) {
      console.warn("[Admin Approval API Notice]:", err?.message || err);
      return res.status(500).json({ success: false, error: err?.message || "Failed to approve member" });
    }
  });

  app.post(["/api/submit-renewal", "/submit-renewal"], async (req, res) => {
    try {
      const {
        uid,
        transactionId,
        paymentMethod = 'QR Code',
        paymentAmount = 100,
        paymentDate,
        paymentTime,
        orderId = '',
        receiptNumber,
        isRazorpay = false,
        expiryDate
      } = req.body || {};

      if (!uid) {
        return res.status(400).json({ error: "Member UID is required" });
      }

      if (!dbAdmin) {
        return res.status(503).json({ success: false, error: "Renewal persistence is unavailable" });
      }

      try {
        const userRef = dbAdmin.collection('users').doc(uid);
        const userSnap = await userRef.get();
        if (!userSnap.exists) {
          return res.status(404).json({ error: "Member not found" });
        }

        const now = new Date();
        const todayStr = now.toISOString().split('T')[0];
        const timeStr = now.toTimeString().split(' ')[0].substring(0, 5);
        const receiptNo = receiptNumber || `RCP-REN-${Date.now().toString().slice(-6)}`;

        const renewalUpdate: any = {
          renewalPending: true,
          renewalTransactionId: transactionId || '',
          renewalDate: admin.firestore.FieldValue.serverTimestamp(),
          renewalPaymentDate: paymentDate || todayStr,
          renewalPaymentTime: paymentTime || timeStr,
          paymentAmount: Number(paymentAmount) || 100,
          paymentId: transactionId || '',
          transactionId: transactionId || '',
          paymentMethod: paymentMethod || 'QR Code',
          paymentStatus: isRazorpay ? 'RENEWAL_AWAITING_APPROVAL' : 'Pending Verification',
          receiptNumber: receiptNo
        };

        if (isRazorpay) {
          renewalUpdate.orderId = orderId || '';
        }

        await userRef.set(renewalUpdate, { merge: true });

        // Save receipt subcollection
        try {
          await userRef.collection('receipts').add({
            receiptNo: receiptNo,
            receiptType: 'Membership Renewal',
            receiptLabel: 'Membership Renewal Receipt',
            amount: Number(paymentAmount) || 100,
            paymentId: transactionId || '',
            orderId: orderId || '',
            transactionId: transactionId || '',
            paymentTime: new Date().toISOString(),
            paymentMethod: paymentMethod || 'QR Code',
            paymentStatus: isRazorpay ? 'RENEWAL_AWAITING_APPROVAL' : 'Pending Verification',
            status: isRazorpay ? 'Paid' : 'Pending Verification',
            paymentDate: paymentDate || todayStr,
            createdAt: admin.firestore.FieldValue.serverTimestamp(),
            memberId: userSnap.data()?.membershipId || uid
          });
        } catch (rErr) {
          console.warn("[Submit Renewal API] Subcollection receipt notice:", rErr);
        }

        return res.json({
          success: true,
          uid,
          receiptNumber: receiptNo,
          renewalData: renewalUpdate
        });
      } catch (dbErr: any) {
        console.warn("[Submit Renewal API Notice - falling back to client Firestore]:", dbErr?.message || dbErr);
        return res.status(500).json({ success: false, error: "Failed to persist renewal request" });
      }
    } catch (err: any) {
      console.warn("[Submit Renewal API Notice]:", err?.message || err);
      return res.status(500).json({ success: false, error: err?.message || "Failed to submit renewal" });
    }
  });

  app.post(["/api/admin/approve-renewal", "/admin/approve-renewal"], async (req, res) => {
    try {
      const { uid, mobile } = req.body || {};
      if (!uid && !mobile) {
        return res.status(400).json({ error: "Member UID or mobile is required" });
      }

      const now = new Date();
      const expiry = new Date();
      expiry.setFullYear(now.getFullYear() + 1);

      if (!dbAdmin || !uid) {
        return res.status(503).json({ success: false, error: "Renewal approval persistence is unavailable" });
      }

      const updatePayload: any = {
        status: 'active',
        isApproved: true,
        renewalPending: false,
        expiryDate: admin.firestore.Timestamp.fromDate(expiry),
        renewalApprovedAt: admin.firestore.FieldValue.serverTimestamp(),
        renewalDate: admin.firestore.FieldValue.serverTimestamp(),
        issueDate: admin.firestore.FieldValue.serverTimestamp()
      };
      const userRef = dbAdmin.collection('users').doc(uid);
      await userRef.set(updatePayload, { merge: true });

      // Invalidate memory cache so next read is fresh
      membersMemoryCache = null;

      return res.json({
        success: true,
        uid,
        status: 'active',
        isApproved: true
      });
    } catch (err: any) {
      console.warn("[Admin Renewal Approval API Notice]:", err?.message || err);
      return res.status(500).json({ success: false, error: err?.message || "Failed to approve renewal" });
    }
  });

  app.post(["/api/update-profile", "/update-profile", "/api/admin/update-member", "/admin/update-member"], async (req, res) => {
    try {
      const { uid, data, mobile } = req.body || {};
      const isAdminMemberUpdate = req.path.includes('/admin/update-member');
      let requesterData: any = {};
      let requesterEmail = '';
      if (isAdminMemberUpdate) {
        const authorization = String(req.headers.authorization || '');
        const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
        if (!token) return res.status(401).json({ error: "Authenticated admin is required" });
        const decoded = await admin.auth().verifyIdToken(token);
        requesterEmail = String(decoded.email || '').toLowerCase();
        const requesterSnap = dbAdmin ? await dbAdmin.collection('users').doc(decoded.uid).get() : null;
        requesterData = requesterSnap?.exists ? requesterSnap.data() || {} : {};
        const allowedAdmin = requesterData.role === 'operator' || requesterData.role === 'admin' || requesterData.isAdmin === true || isMainAdminAccount(requesterEmail);
        if (!allowedAdmin) return res.status(403).json({ error: "Admin access is required" });
      }
      if (!uid && !mobile) {
        return res.status(400).json({ error: "UID or mobile is required" });
      }

      const cleanData: any = {};
      const mainAdminUpdate = !isAdminMemberUpdate || isMainAdminAccount(requesterEmail, requesterData);
      const districtEditableKeys = new Set(['name','mobile','address','postOffice','pincode','bloodGroup','assemblyConstituency']);
      if (data && typeof data === 'object') {
        for (const [k, v] of Object.entries(data)) {
          if (v !== undefined && (mainAdminUpdate || districtEditableKeys.has(k))) cleanData[k] = v;
        }
      }

      let writeSuccess = false;
      let targetUid = uid;

      // If targetUid is missing or starts with offline_, attempt to resolve by mobile
      if (!targetUid && mobile) {
        const cleanMob = String(mobile).replace(/\D/g, '');
        if (cleanMob) {
          try {
            const q = query(collection(clientDb, 'users'), where('mobile', '==', cleanMob), limit(1));
            const snap = await getDocs(q);
            if (!snap.empty) {
              targetUid = snap.docs[0].id;
            }
          } catch (lookupErr: any) {
            console.warn("[Admin Update Member Mobile Lookup]:", lookupErr?.message || lookupErr);
          }
        }
      }

      if (targetUid) {
        // Try dbAdmin first if initialized and credentialed
        if (dbAdmin) {
          try {
            if (isAdminMemberUpdate && !mainAdminUpdate) {
              const district = getDistrictAdminDistrict(requesterEmail) || requesterData.district;
              const target = await dbAdmin.collection('users').doc(targetUid).get();
              if (!district || !target.exists || !isDistrictMatch(district, target.data()?.district)) {
                return res.status(403).json({ error: 'Member is outside your assigned district' });
              }
            }
            await dbAdmin.collection('users').doc(targetUid).set(cleanData, { merge: true });
            writeSuccess = true;
          } catch (dbErr: any) {
            console.warn("[Admin Update Member dbAdmin notice]:", dbErr?.message || dbErr);
          }
        }
      }

      // Invalidate cache
      membersMemoryCache = null;

      if (writeSuccess) {
        return res.json({ success: true, uid: targetUid || mobile, updated: true });
      } else {
        return res.status(500).json({ success: false, error: "Failed to persist member update to database" });
      }
    } catch (err: any) {
      console.warn("[Update Profile Server API Note]:", err?.message || err);
      return res.status(500).json({ success: false, error: err?.message || "Internal server error during update" });
    }
  });

  app.post(["/api/admin/save-settings", "/api/save-settings"], async (req, res) => {
    try {
      const { settings } = req.body || {};
      if (!settings || typeof settings !== 'object') {
        return res.status(400).json({ success: false, error: "Settings object is required" });
      }

      const cleanSettings: Record<string, any> = {};
      for (const [k, v] of Object.entries(settings)) {
        if (v !== undefined) {
          cleanSettings[k] = v;
        }
      }

      console.log("[save-settings API] Processing settings update:", {
        razorpayEnabled: cleanSettings.razorpayEnabled,
        qrCodePaymentEnabled: cleanSettings.qrCodePaymentEnabled,
        updatedKeys: Object.keys(cleanSettings)
      });

      let writeSuccess = false;
      let dbErrMessage = '';
      let clientErrMessage = '';

      // 1. Try dbAdmin first if initialized
      if (dbAdmin) {
        try {
          await dbAdmin.collection('settings').doc('main_config').set({
            ...cleanSettings,
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          }, { merge: true });
          writeSuccess = true;
          console.log("[save-settings API] Saved via dbAdmin successfully");
        } catch (dbErr: any) {
          dbErrMessage = dbErr?.message || String(dbErr);
          console.warn("[save-settings API dbAdmin note]:", dbErrMessage);
        }
      }

      if (writeSuccess) {
        // Read back document to verify persistence
        let verifiedData: any = null;
        try {
          if (dbAdmin) {
            const snap = await dbAdmin.collection('settings').doc('main_config').get();
            if (snap.exists) verifiedData = snap.data();
          } else if (clientDb) {
            const snap = await getDoc(doc(clientDb, 'settings', 'main_config'));
            if (snap.exists()) verifiedData = snap.data();
          }
        } catch (readErr) {
          console.warn("[save-settings API verification note]:", readErr);
        }

        return res.json({
          success: true,
          message: "Settings persisted successfully to database",
          settings: verifiedData || cleanSettings
        });
      } else {
        return res.status(500).json({
          success: false,
          error: "Failed to persist settings to Firestore",
          details: { dbError: dbErrMessage, clientError: clientErrMessage }
        });
      }
    } catch (err: any) {
      console.error("[save-settings API Error]:", err);
      return res.status(500).json({
        success: false,
        error: err?.message || "Internal server error saving settings"
      });
    }
  });

  app.get(["/api/settings", "/api/admin/get-settings"], async (req, res) => {
    try {
      let data: any = null;
      if (dbAdmin) {
        try {
          const snap = await dbAdmin.collection('settings').doc('main_config').get();
          if (snap.exists) data = snap.data();
        } catch (e) {}
      }
      if (data) {
        return res.json({ success: true, settings: data });
      }
      return res.status(404).json({ success: false, error: "Settings not found" });
    } catch (err: any) {
      return res.status(500).json({ success: false, error: err?.message || "Failed to fetch settings" });
    }
  });

  app.post(["/api/submit-claim", "/submit-claim"], async (req, res) => {
    try {
      const { claim, claimId, userMobile, uid } = req.body || {};
      if (!claim || typeof claim !== 'object') {
        return res.status(400).json({ error: "Valid claim payload is required" });
      }

      if (!dbAdmin) {
        return res.json({ success: true, note: "Handled via client Firestore" });
      }

      const cleanClaim: any = {
        ...claim,
        serverSubmittedAt: admin.firestore.FieldValue.serverTimestamp()
      };

      let savedId = claimId;
      if (claimId) {
        await dbAdmin.collection('claims').doc(claimId).set(cleanClaim, { merge: true });
      } else {
        const docRef = await dbAdmin.collection('claims').add(cleanClaim);
        savedId = docRef.id;
      }

      // Also update user profile with latest contact and bank details if provided
      const targetUid = uid || claim.uid;
      const targetMob = userMobile || claim.userMobile;
      if (targetUid || targetMob) {
        const userUpdate: any = {};
        if (claim.panNumber) userUpdate.panNumber = claim.panNumber;
        if (claim.settlementAccountNumber) userUpdate.settlementAccountNumber = claim.settlementAccountNumber;
        if (claim.settlementBankName) userUpdate.settlementBankName = claim.settlementBankName;
        if (claim.settlementBranch) userUpdate.settlementBranch = claim.settlementBranch;
        if (claim.settlementIfsc) userUpdate.settlementIfsc = claim.settlementIfsc;

        if (Object.keys(userUpdate).length > 0) {
          if (targetUid) {
            await dbAdmin.collection('users').doc(targetUid).set(userUpdate, { merge: true }).catch(() => {});
          }
          if (targetMob) {
            const cleanMob = String(targetMob).replace(/\D/g, '');
            if (cleanMob.length === 10) {
              const uSnap = await dbAdmin.collection('users').where('mobile', '==', cleanMob).get().catch(() => null);
              if (uSnap && !uSnap.empty) {
                for (const d of uSnap.docs) {
                  await d.ref.set(userUpdate, { merge: true }).catch(() => {});
                }
              }
            }
          }
        }
      }

      return res.json({ success: true, id: savedId });
    } catch (err: any) {
      console.error("[Submit Claim API] Error:", err);
      return res.status(500).json({ error: err.message || "Failed to submit claim" });
    }
  });

  app.post(["/api/admin/bulk-approve-members", "/admin/bulk-approve-members"], async (req, res) => {
    try {
      const { uids } = req.body || {};
      if (!dbAdmin) {
        return res.status(500).json({ error: "Database service unavailable on server" });
      }

      let docsToApprove: FirebaseFirestore.DocumentReference[] = [];

      if (Array.isArray(uids) && uids.length > 0) {
        docsToApprove = uids.map((id: string) => dbAdmin!.collection('users').doc(id));
      } else {
        const pendingSnap = await dbAdmin.collection('users').where('status', '==', 'pending').limit(200).get();
        docsToApprove = pendingSnap.docs.map(d => d.ref);
      }

      if (docsToApprove.length === 0) {
        return res.json({ success: true, count: 0, message: "No pending members to approve" });
      }

      const expiry = new Date();
      expiry.setFullYear(expiry.getFullYear() + 1);
      const expiryTimestamp = admin.firestore.Timestamp.fromDate(expiry);

      const batch = dbAdmin.batch();
      for (const ref of docsToApprove) {
        batch.update(ref, {
          status: 'active',
          isApproved: true,
          expiryDate: expiryTimestamp,
          issueDate: admin.firestore.FieldValue.serverTimestamp(),
          renewalPending: false
        });
      }

      await batch.commit();
      console.log(`[Bulk Admin Approval API] Approved ${docsToApprove.length} members`);

      return res.json({
        success: true,
        count: docsToApprove.length
      });
    } catch (err: any) {
      console.error("[Bulk Admin Approval API] Error:", err);
      return res.status(500).json({ error: err.message || "Failed bulk approval" });
    }
  });

  app.post(["/api/admin/reset-claims-counter", "/admin/reset-claims-counter"], async (req, res) => {
    try {
      if (!dbAdmin) {
        return res.status(500).json({ error: "Database not connected" });
      }
      const claimsSnap = await dbAdmin.collection('claims').get();
      let maxSerial = 0;
      let maxRed = 0;
      let maxOrange = 0;
      let maxGreen = 0;

      claimsSnap.docs.forEach(d => {
        const data = d.data();
        const num = typeof data.serialNo === 'number' ? data.serialNo : parseInt(String(data.serialNo || data.tokenNo || '').replace(/\D/g, ''), 10);
        if (!isNaN(num) && num > maxSerial) maxSerial = num;
        const tok = String(data.tokenNo || data.serialNo || '');
        if (tok.startsWith('R-')) {
          const rNum = parseInt(tok.replace('R-', ''), 10);
          if (!isNaN(rNum) && rNum > maxRed) maxRed = rNum;
        } else if (tok.startsWith('O-')) {
          const oNum = parseInt(tok.replace('O-', ''), 10);
          if (!isNaN(oNum) && oNum > maxOrange) maxOrange = oNum;
        } else if (tok.startsWith('G-')) {
          const gNum = parseInt(tok.replace('G-', ''), 10);
          if (!isNaN(gNum) && gNum > maxGreen) maxGreen = gNum;
        }
      });

      const nextCounter = claimsSnap.empty ? 0 : Math.max(claimsSnap.size, maxSerial);
      await dbAdmin.collection('system').doc('totals').set({
        claimsCounter: nextCounter,
        redClaimsCounter: maxRed,
        orangeClaimsCounter: maxOrange,
        greenClaimsCounter: maxGreen
      }, { merge: true });

      return res.json({ 
        success: true, 
        totalClaims: claimsSnap.size, 
        nextStartingNumber: nextCounter + 1,
        maxRed,
        maxOrange,
        maxGreen
      });
    } catch (err: any) {
      console.error("Error resetting claims counter:", err);
      return res.status(500).json({ error: err.message || "Failed to reset counter" });
    }
  });

  // ============================================================================
  // RAZORPAY WEBHOOK ENDPOINT
  // Applies a Razorpay payment that Razorpay reports as captured (registration ₹200 / renewal ₹100)
  // to the member named in the order notes. Idempotent: safe to call from the webhook and from
  // the member's own browser when the checkout callback never reached the server.
  const applyCapturedRazorpayPayment = async (paymentEntity: any, source: string): Promise<string> => {
    if (isFullyRefunded(paymentEntity)) { try { await markRazorpayRefund(paymentEntity, source); } catch (_) {} return 'refunded'; }
    if (dbAdmin && paymentEntity?.id) { const ex = await dbAdmin.collection('payments').doc(String(paymentEntity.id)).get(); if (ex.exists && ex.data()?.status === 'REFUNDED') return 'refunded'; }
          const paymentId = paymentEntity.id;
          const orderId = paymentEntity.order_id;
          const amountPaise = paymentEntity.amount;
          let notes = paymentEntity.notes || {};
          try {
            const { keyId, keySecret } = getRazorpayCredentials();
            const authHeader = "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");
            if (orderId) {
              const orderRes = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}`, { headers: { Authorization: authHeader } });
              if (orderRes.ok) {
                const verifiedOrder:any = await orderRes.json();
                if (Number(verifiedOrder.amount) !== Number(amountPaise)) return "amount_mismatch";
                notes = verifiedOrder.notes || notes;
              }
            }
          } catch (orderErr:any) {
            console.warn("[Razorpay Apply] Order verification notice:", orderErr?.message || orderErr);
          }
          const paymentType = notes.paymentType || (amountPaise === 20000 ? 'registration' : amountPaise === 10000 ? 'renewal' : '');
          let memberId = String(notes.memberId || '').trim();

          // Older/alternate order notes can contain a membership ID or only mobile.
          if (dbAdmin && (!memberId || !(await dbAdmin.collection('users').doc(memberId).get()).exists)) {
            const cleanMobile = (v:any) => String(v || '').replace(/\D/g, '').slice(-10);
            const noteMobile = cleanMobile(notes.mobile);
            const allUsers = await dbAdmin.collection('users').get();
            const matched = allUsers.docs.find(d => String((d.data() || {}).membershipId || (d.data() || {}).memberId || '') === memberId)
              || allUsers.docs.find(d => noteMobile && cleanMobile((d.data() || {}).mobile) === noteMobile);
            if (matched) memberId = matched.id;
          }

          console.log(`[Razorpay Apply] Event: ${event}, PaymentID: ${paymentId}, Type: ${paymentType}, MemberId: ${memberId}`);

          if (dbAdmin && memberId && ['registration','renewal'].includes(paymentType) && ((paymentType === 'registration' && amountPaise === 20000) || (paymentType === 'renewal' && amountPaise === 10000))) {
            try {
              const existingPay = await dbAdmin.collection('payments').doc(paymentId).get();
              const userRef = dbAdmin.collection('users').doc(memberId);
              const userDoc = await userRef.get();
              const existingUser:any = userDoc.exists ? userDoc.data() || {} : {};
              const memberAlreadyProcessed = memberHasAppliedPayment(existingUser, paymentId);
              const receiptRef = userRef.collection('receipts').doc(getRazorpayReceiptDocumentId(paymentId));
              const [receiptDoc, legacyPaymentReceipt, legacyTransactionReceipt] = await Promise.all([
                receiptRef.get(),
                userRef.collection('receipts').where('paymentId', '==', paymentId).limit(1).get(),
                userRef.collection('receipts').where('transactionId', '==', paymentId).limit(1).get()
              ]);
              const receiptAlreadySaved = receiptDoc.exists || !legacyPaymentReceipt.empty || !legacyTransactionReceipt.empty;
              if (!existingPay.exists || existingPay.data()?.status !== 'SUCCESS' || !memberAlreadyProcessed || !receiptAlreadySaved) {
                await dbAdmin.collection('payments').doc(paymentId).set({
                  paymentId,
                  orderId,
                  amount: amountPaise / 100,
                  currency: paymentEntity.currency || 'INR',
                  paymentType,
                  memberId,
                  status: 'SUCCESS',
                  source,
                  verifiedAt: admin.firestore.FieldValue.serverTimestamp()
                }, { merge: true });

                if (userDoc.exists) {
                  const capturedAtCandidate = paymentEntity.created_at ? new Date(Number(paymentEntity.created_at) * 1000) : new Date();
                  const now = Number.isNaN(capturedAtCandidate.getTime()) ? new Date() : capturedAtCandidate;
                  const userData = userDoc.data() || {};
                  await dbAdmin.collection('payments').doc(paymentId).set({
                    membershipId: userData.membershipId || '', name: userData.name || '', mobile: userData.mobile || '',
                    paymentDate: now.toISOString().split('T')[0], paymentTime: now.toISOString(), paymentStatus: 'PAYMENT_VERIFIED'
                  }, { merge: true });
                  const receiptNo = `RCP-${paymentType === 'renewal' ? 'REN' : 'REG'}-${String(paymentId).slice(-8).toUpperCase()}`;
                  if (!memberAlreadyProcessed && paymentType === 'registration') {
                    const expiry = new Date(now);
                    expiry.setFullYear(expiry.getFullYear() + 1);
                    await userRef.update({
                      status: 'active',
                      isApproved: true,
                      isPaid: true,
                      paymentAmount: 200,
                      paymentId,
                      orderId,
                      paymentMethod: 'Razorpay',
                      paymentStatus: 'PAYMENT_VERIFIED',
                      registrationDate: userData.registrationDate || admin.firestore.FieldValue.serverTimestamp(),
                      expiryDate: admin.firestore.Timestamp.fromDate(expiry),
                      renewalPending: false,
                      paymentVerifiedAt: admin.firestore.FieldValue.serverTimestamp(),
                      transactionId: paymentId,
                      receiptNumber: receiptNo
                    });
                  } else if (!memberAlreadyProcessed && paymentType === 'renewal') {
                    const expiry = new Date(now);
                    expiry.setFullYear(expiry.getFullYear() + 1);
                    await userRef.update({
                      status: 'active',
                      isApproved: true,
                      isPaid: true,
                      renewalPending: false,
                      renewalTransactionId: paymentId,
                      renewalDate: admin.firestore.Timestamp.fromDate(now),
                      renewalApprovedAt: admin.firestore.FieldValue.serverTimestamp(),
                      paymentAmount: 100,
                      paymentId,
                      orderId,
                      paymentMethod: 'Razorpay',
                      paymentStatus: 'RENEWAL_AUTO_APPROVED',
                      expiryDate: admin.firestore.Timestamp.fromDate(expiry),
                      issueDate: admin.firestore.FieldValue.serverTimestamp(),
                      transactionId: paymentId,
                      renewalPaymentDate: now.toISOString().split('T')[0],
                      receiptNumber: receiptNo
                    });
                  }
                  if (!receiptAlreadySaved) {
                    await receiptRef.set({
                      receiptNo: memberAlreadyProcessed && userData.receiptNumber ? userData.receiptNumber : receiptNo,
                      receiptType: paymentType === 'renewal' ? 'Membership Renewal' : 'Membership Fee',
                      receiptLabel: paymentType === 'renewal' ? 'Membership Renewal Receipt' : 'Membership Registration Receipt',
                      amount: amountPaise / 100,
                      paymentId, orderId, transactionId: paymentId,
                      paymentTime: paymentEntity.created_at ? new Date(Number(paymentEntity.created_at) * 1000).toISOString() : now.toISOString(),
                      paymentMethod: 'Razorpay',
                      paymentStatus: paymentType === 'renewal' ? 'RENEWAL_AUTO_APPROVED' : 'PAYMENT_VERIFIED',
                      status: 'Paid', paymentDate: now.toISOString().split('T')[0],
                      createdAt: admin.firestore.FieldValue.serverTimestamp(),
                      memberId: userData.membershipId || userData.memberId || memberId,
                      source
                    }, { merge: true });
                  }
                }
              }
            } catch (dbAdminErr: any) {
              console.warn("[Razorpay Apply] Firestore write notice:", dbAdminErr?.message || dbAdminErr);
            }
          }
    return 'done';
  };

  // Self-healing: the member's browser asks the server to check its last Razorpay order.
  // Used when the payment app (GPay/PhonePe) reloaded the page and the checkout callback was lost.
  app.post(["/api/razorpay/reconcile-order", "/razorpay/reconcile-order"], async (req, res) => {
    try {
      const orderId = String(req.body?.orderId || '').trim();
      if (!/^order_[A-Za-z0-9]+$/.test(orderId)) return res.status(400).json({ error: "Invalid order id" });
      if (!dbAdmin) return res.status(503).json({ error: "Database unavailable" });
      const { keyId, keySecret } = getRazorpayCredentials();
      if (!keyId || !keySecret) return res.status(503).json({ error: "Razorpay not configured" });
      const authHeader = "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64");
      const pr = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}/payments`, { headers: { Authorization: authHeader } });
      if (!pr.ok) return res.status(502).json({ error: "Could not read order from Razorpay" });
      const list: any = await pr.json();
      const items: any[] = Array.isArray(list?.items) ? list.items : [];
      const captured = items.find(p => p.status === 'captured');
      if (!captured) {
        const authorized = items.find(p => p.status === 'authorized');
        return res.json({ status: authorized ? 'authorized' : items.length ? 'not_captured' : 'no_payment' });
      }
      const existing = await dbAdmin.collection('payments').doc(captured.id).get();
      const alreadyRecorded = existing.exists && existing.data()?.status === 'SUCCESS';
      const result = await applyCapturedRazorpayPayment(captured, 'browser-reconcile');
      if (result === 'amount_mismatch') return res.status(409).json({ status: 'amount_mismatch' });
      const after = await dbAdmin.collection('payments').doc(captured.id).get();
      const recorded = after.exists && after.data()?.status === 'SUCCESS';
      return res.json({ status: recorded ? (alreadyRecorded ? 'already_recorded' : 'recorded') : 'unresolved', paymentId: captured.id });
    } catch (err: any) {
      console.error("[Razorpay Reconcile] Error:", err?.message || err);
      return res.status(500).json({ error: "Reconcile failed" });
    }
  });

  // Receives asynchronous payment updates (payment.captured, order.paid, payment.failed)
  // ============================================================================
  app.post(["/api/razorpay/webhook", "/razorpay/webhook"], async (req, res) => {
    try {
      const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || process.env.RAZORPAY_KEY_SECRET || "";
      const signature = req.headers['x-razorpay-signature'] as string;

      if (!webhookSecret) {
        return res.status(503).json({ status: "webhook_not_configured" });
      }
      if (!signature) {
        return res.status(400).json({ status: "missing_signature" });
      }
      const rawBody = (req as any).rawBody;
      if (!rawBody) {
        return res.status(400).json({ status: "missing_raw_body" });
      }
      const expectedSig = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
      const providedBuffer = Buffer.from(signature);
      const expectedBuffer = Buffer.from(expectedSig);
      if (providedBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(providedBuffer, expectedBuffer)) {
        console.error("Razorpay Webhook Signature Mismatch!");
        return res.status(400).json({ status: "invalid_signature" });
      }

      const eventData = req.body || {};
      const event = eventData.event;

      if (String(event || '').startsWith('refund.') || event === 'payment.refunded') {
        const rp = eventData.payload?.payment?.entity;
        if (rp) { try { await markRazorpayRefund(rp, 'webhook'); } catch (e: any) { console.warn('[Razorpay Webhook] refund mark notice:', e?.message || e); } }
      }
      if (event === 'payment.captured' || event === 'order.paid') {
        const paymentEntity = eventData.payload?.payment?.entity;
        if (paymentEntity) {
          const applied = await applyCapturedRazorpayPayment(paymentEntity, 'webhook');
          if (applied === 'amount_mismatch') return res.status(409).json({ status: "amount_mismatch" });
        }
      }

      return res.json({ status: "ok" });
    } catch (err: any) {
      console.error("Razorpay webhook error:", err);
      return res.status(500).json({ error: err.message });
    }
  });

async function startServer() {
  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
    
    // Explicit SPA fallback for deep paths in development
    app.get('*all', async (req, res, next) => {
      // Avoid intercepting API routes that might fall through
      if (req.originalUrl.startsWith('/api')) {
        return next();
      }
      try {
        const url = req.originalUrl;
        const indexHtmlPath = path.resolve(process.cwd(), 'index.html');
        if (fs.existsSync(indexHtmlPath)) {
          const html = fs.readFileSync(indexHtmlPath, 'utf-8');
          const transformedHtml = await vite.transformIndexHtml(url, html);
          res.status(200).set({ 'Content-Type': 'text/html' }).end(transformedHtml);
        } else {
          next();
        }
      } catch (e) {
        next(e);
      }
    });
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*all', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  startServer();
}

export default app;
