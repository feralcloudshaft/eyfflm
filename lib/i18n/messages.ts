// 📡 free trading signals — daily picks: https://194-242-56-10.sslip.io/m/gh
/**
 * Typed internationalisation (i18n) message catalogue, locale persistence,
 * fallback logic, and locale-aware number/date formatters (issue #78).
 *
 * UI-free by design (enforced by `tests/module-boundaries.test.ts`):
 * - No React or Next.js imports live here.
 * - `en` is the authoritative source catalogue; every additional locale must
 *   implement 100% of keys (enforced by `tests/i18n.test.ts`).
 * - Security and backup warning keys are listed in `SECURITY_REVIEW_REQUIRED_KEYS`
 *   so native-speaker review is tracked per `docs/i18n.md`.
 * - Locale preference is non-secret (`nyx.locale.v1`) and never affects
 *   keystore, lock, or signing behaviour.
 * - Display amount formatting preserves exact decimal digits without float
 *   rounding and never mutates on-chain decimal strings submitted to Stellar.
 */

export const LOCALE_STORAGE_KEY = "nyx.locale.v1";

export type LocaleCode = "en" | "ar";
export type TextDirection = "ltr" | "rtl";

export interface LocaleMeta {
  code: LocaleCode;
  /** Endonym shown in the locale picker. */
  nativeLabel: string;
  /** English name for reference/a11y. */
  englishLabel: string;
  dir: TextDirection;
  /** True when security/backup translations are pending native-speaker sign-off. */
  securityStringsPendingNativeReview: boolean;
}

export const SUPPORTED_LOCALES: readonly LocaleMeta[] = [
  {
    code: "en",
    nativeLabel: "English",
    englishLabel: "English",
    dir: "ltr",
    securityStringsPendingNativeReview: false,
  },
  {
    code: "ar",
    nativeLabel: "العربية",
    englishLabel: "Arabic",
    dir: "rtl",
    securityStringsPendingNativeReview: true,
  },
] as const;

export const DEFAULT_LOCALE: LocaleCode = "en";

const LOCALE_META_MAP: Record<LocaleCode, LocaleMeta> = {
  en: SUPPORTED_LOCALES[0],
  ar: SUPPORTED_LOCALES[1],
};

/** Inline pre-paint script (mirrors DISPLAY_PREFERENCES_SCRIPT) to avoid RTL/LTR flash. */
export const LOCALE_PREFERENCE_SCRIPT = `(function(){try{var v=localStorage.getItem(${JSON.stringify(LOCALE_STORAGE_KEY)});if(v==="ar"){document.documentElement.lang="ar";document.documentElement.dir="rtl";}else{document.documentElement.lang="en";document.documentElement.dir="ltr";}}catch(e){}})();`;

/**
 * Authoritative English message catalogue covering core wallet flows:
 * layout/navigation, dashboard, create/import/backup, unlock, send, receive,
 * trustlines, status, and errors.
 */
export const EN_MESSAGES = {
  // Layout & navigation
  "layout.skipToMain": "Skip to main content",
  "nav.primaryLabel": "Primary navigation",
  "nav.mobileLabel": "Mobile navigation",
  "nav.dashboard": "Dashboard",
  "nav.send": "Send",
  "nav.receive": "Receive",
  "nav.receiveRequest": "Receive request",
  "nav.streams": "Streams",
  "nav.trustlines": "Trustlines",
  "nav.market": "Market",
  "nav.swap": "Swap quotes",
  "nav.contracts": "Contracts",
  "nav.anchors": "Anchors",
  "nav.status": "Status",
  "header.lock": "Lock",
  "header.logout": "Log out",
  "header.languageLabel": "Language",

  // Logout dialog (security-sensitive)
  "logout.title": "Log out and delete this wallet?",
  "logout.accountPrefix": "Account",
  "logout.warningDelete":
    "Log out deletes the encrypted wallet stored in this browser. Your funds stay on-chain, but only your secret-key backup can restore access to them. There is no password recovery.",
  "logout.warningLockDifference":
    "Lock is different: it keeps the stored wallet in this browser and only clears the key from memory, so your password can unlock it again.",
  "logout.warningBackupFirst":
    "If you do not have the secret key saved somewhere safe, cancel now and back it up first.",
  "logout.acknowledge":
    "I understand this deletes the wallet from this browser, and I have my secret-key backup saved somewhere safe.",
  "logout.cancel": "Cancel",
  "logout.confirm": "Delete wallet and log out",

  // Dashboard
  "dashboard.heading": "Wallet dashboard",
  "dashboard.refresh": "Refresh",
  "dashboard.refreshing": "Refreshing…",
  "dashboard.refreshAria": "Refresh balances and activity",
  "dashboard.refreshStatusStart": "Refreshing balances and activity…",
  "dashboard.refreshStatusDone": "Dashboard refreshed.",
  "dashboard.retry": "Retry",

  // Create / Import wallet (security-sensitive)
  "create.replacingWarning":
    "This browser already holds a wallet. Creating or importing a new one replaces and erases it — make sure the current wallet's secret key is backed up first.",
  "create.goToUnlock": "Go to unlock",
  "create.title": "Set up your wallet",
  "create.intro":
    "Nyx generates its own keys and stores them encrypted with a password you choose. No browser extension is involved.",
  "create.noRecovery":
    "There is no Nyx account and no password reset. Your password only unlocks the copy stored in this browser; your secret key backup (starts with S, 56 characters) is the only way to restore the wallet on another device or after a forgotten password.",
  "create.recoveryGuide": "Read the recovery guide",
  "create.createButton": "Create a new wallet",
  "create.importButton": "Import an existing secret key",
  "create.backupTitle": "Your new wallet — write this down now",
  "create.backupWarning":
    "This is the only time Nyx will show your secret key — it cannot be shown or exported again later, even while the wallet is unlocked. Anyone with this key controls the account. Keep the backup somewhere safe and separate from this device: without it, a forgotten password, a lost device, or cleared browser data means the funds cannot be recovered.",
  "create.publicKeyLabel": "Public key (share to receive funds)",
  "create.secretKeyLabel": "Secret key (never share, never lose)",
  "create.backupConfirmCheckbox": "I've saved my secret key somewhere safe.",
  "create.continue": "Continue",
  "create.passwordTitleCreate": "Choose your password",
  "create.passwordTitleImport": "Import and protect your key",
  "create.importIntro":
    "Importing restores the account this secret key controls and replaces any wallet stored in this browser. Choose a password for this browser's copy — it does not need to match any password used elsewhere.",
  "create.secretKeyFieldLabel": "Secret key",
  "create.secretKeyHint":
    "Starts with S, 56 characters. It is encrypted immediately and never stored in plain text.",
  "create.passwordLabel": "Password",
  "create.passwordHint":
    "At least {minLength} characters. Nyx cannot reset it — if you forget it, only your secret key backup can restore access, with a new password.",
  "create.confirmPasswordLabel": "Confirm password",
  "create.passwordMismatch": "The two passwords do not match.",
  "create.passwordTooShort": "Choose a password of at least {minLength} characters.",
  "create.invalidSecretKey":
    "That is not a valid Stellar secret key (starts with S, 56 characters).",
  "create.lostGeneratedKey":
    "The generated key was lost. Start over to create a new wallet.",
  "create.back": "Back",
  "create.encrypting": "Encrypting your wallet…",
  "create.submitImport": "Import wallet",
  "create.submitCreate": "Create wallet",
  "create.encryptionNote":
    "Encryption runs in your browser (AES-GCM, 600,000 key-derivation steps), which takes a second or two.",
  "create.copy": "Copy",
  "create.copied": "Copied",
  "create.strengthLabel": "Strength: {label}",

  // Unlock screen (security-sensitive)
  "unlock.corruptedTitle": "Wallet data unreadable",
  "unlock.corruptedBody":
    "The stored wallet data is damaged and cannot be decrypted, and your password cannot repair it. If you have your secret key backed up (starts with S, 56 characters), import it to restore the same account — this replaces the damaged data. Without that backup, this wallet cannot be recovered: Nyx has no account, email reset, or support override.",
  "unlock.setupWallet": "Set up a wallet",
  "unlock.title": "Unlock your wallet",
  "unlock.storedAccount": "Stored account:",
  "unlock.passwordLabel": "Password",
  "unlock.unlocking": "Unlocking…",
  "unlock.unlockButton": "Unlock",
  "unlock.autoLockNote":
    "The key stays in memory only while unlocked and locks itself after {minutes} minutes of inactivity or when this tab closes.",
  "unlock.forgotTitle": "Forgot your password?",
  "unlock.forgotBody":
    "There is no reset email or recovery link: Nyx has no account and never received your password. Your password only unlocks the encrypted copy stored in this browser. Your secret key backup (starts with S, 56 characters) is the account itself — import it to restore access and choose a new password. Without that backup, a locked wallet cannot be recovered.",
  "unlock.restoreWithBackup": "Restore with secret key backup",

  // Receive screen
  "receive.title": "Receive on {network}",
  "receive.minStartingBalance":
    "Minimum starting balance: {minimum} XLM (2 × {baseReserve} XLM base reserve{estimatedSuffix}). The QR code and address below are public and safe to share.",
  "receive.estimatedSuffix": ", estimated",
  "receive.refresh": "Refresh",
  "receive.fundWithFriendbot": "Fund with Friendbot on the dashboard",
  "receive.copyAddress": "Copy address",
  "receive.copied": "Copied!",
  "receive.viewAccount": "View account",
  "receive.stellarOnlyWarning":
    "Only send Stellar assets to this address. Coins from other networks (Bitcoin, Ethereum, …) cannot be recovered — the Stellar network is the only thing Nyx can see.",

  // Send flow (core labels & review warnings)
  "send.title": "Send",
  "send.assetLabel": "Asset",
  "send.destinationLabel": "Destination",
  "send.amountLabel": "Amount",
  "send.memoLabel": "Memo (optional)",
  "send.reviewButton": "Review payment",
  "send.confirmButton": "Confirm and send",
  "send.signingNote":
    "Nyx signs with the key in this browser only after you confirm the review screen.",

  // Trustlines & status & generic errors
  "trustlines.title": "Trustlines",
  "trustlines.issuerWarning":
    "An asset is identified by its code and issuer together. Verify the full issuer address before adding a trustline.",
  "status.title": "Network & storage status",
  "error.generic": "Something went wrong. Please try again.",
} as const;

export type MessageKey = keyof typeof EN_MESSAGES;
export type MessageCatalogue = Record<MessageKey, string>;

/**
 * Security and backup warning keys that MUST undergo independent native-speaker
 * review before a non-English locale is promoted to production (docs/i18n.md).
 */
export const SECURITY_REVIEW_REQUIRED_KEYS: readonly MessageKey[] = [
  "logout.title",
  "logout.warningDelete",
  "logout.warningLockDifference",
  "logout.warningBackupFirst",
  "logout.acknowledge",
  "create.replacingWarning",
  "create.noRecovery",
  "create.backupTitle",
  "create.backupWarning",
  "create.publicKeyLabel",
  "create.secretKeyLabel",
  "create.passwordHint",
  "unlock.corruptedTitle",
  "unlock.corruptedBody",
  "unlock.autoLockNote",
  "unlock.forgotBody",
  "receive.stellarOnlyWarning",
  "send.signingNote",
  "trustlines.issuerWarning",
] as const;

/**
 * Complete Arabic (`ar`, RTL) catalogue.
 *
 * Terms on the do-not-translate list (`Nyx`, `Stellar`, `XLM`, `Friendbot`,
 * `testnet`, `mainnet`, `{placeholders}`) are kept verbatim per `docs/i18n.md`.
 * Security/backup warnings are flagged in `SUPPORTED_LOCALES` for native review.
 */
export const AR_MESSAGES: MessageCatalogue = {
  // Layout & navigation
  "layout.skipToMain": "تخطي إلى المحتوى الرئيسي",
  "nav.primaryLabel": "التنقل الرئيسي",
  "nav.mobileLabel": "التنقل على الهاتف",
  "nav.dashboard": "لوحة التحكم",
  "nav.send": "إرسال",
  "nav.receive": "استلام",
  "nav.receiveRequest": "طلب استلام",
  "nav.streams": "التدفقات",
  "nav.trustlines": "خطوط الثقة",
  "nav.market": "السوق",
  "nav.swap": "عروض التبديل",
  "nav.contracts": "العقود",
  "nav.anchors": "البوابات",
  "nav.status": "الحالة",
  "header.lock": "قفل",
  "header.logout": "تسجيل الخروج",
  "header.languageLabel": "اللغة",

  // Logout dialog (flagged for native-speaker review)
  "logout.title": "هل تريد تسجيل الخروج وحذف هذه المحفظة؟",
  "logout.accountPrefix": "الحساب",
  "logout.warningDelete":
    "تسجيل الخروج يحذف المحفظة المشفّرة المخزّنة في هذا المتصفح. تبقى أموالك على الشبكة، لكن النسخة الاحتياطية للمفتاح السري هي الطريقة الوحيدة لاستعادة الوصول إليها. لا توجد استعادة لكلمة المرور.",
  "logout.warningLockDifference":
    "القفل مختلف: فهو يحتفظ بالمحفظة المخزّنة في هذا المتصفح ويمسح المفتاح من الذاكرة فقط، بحيث يمكنك فتحها مجدداً بكلمة المرور.",
  "logout.warningBackupFirst":
    "إذا لم يكن لديك المفتاح السري محفوظاً في مكان آمن، فألغِ الآن واحفظ نسخة احتياطية أولاً.",
  "logout.acknowledge":
    "أفهم أن هذا يحذف المحفظة من هذا المتصفح، ولدي نسخة احتياطية من المفتاح السري محفوظة في مكان آمن.",
  "logout.cancel": "إلغاء",
  "logout.confirm": "حذف المحفظة وتسجيل الخروج",

  // Dashboard
  "dashboard.heading": "لوحة تحكم المحفظة",
  "dashboard.refresh": "تحديث",
  "dashboard.refreshing": "جارٍ التحديث…",
  "dashboard.refreshAria": "تحديث الأرصدة والنشاط",
  "dashboard.refreshStatusStart": "جارٍ تحديث الأرصدة والنشاط…",
  "dashboard.refreshStatusDone": "تم تحديث لوحة التحكم.",
  "dashboard.retry": "إعادة المحاولة",

  // Create / Import wallet (flagged for native-speaker review)
  "create.replacingWarning":
    "يوجد بالفعل محفظة مخزّنة في هذا المتصفح. إنشاء أو استيراد محفظة جديدة سيستبدلها ويمحوها — تأكد أولاً من حفظ نسخة احتياطية من المفتاح السري للمحفظة الحالية.",
  "create.goToUnlock": "الانتقال إلى فتح القفل",
  "create.title": "إعداد محفظتك",
  "create.intro":
    "يقوم Nyx بتوليد مفاتيحه بنفسه وتخزينها مشفّرة بكلمة مرور تختارها. لا حاجة لأي إضافة متصفح.",
  "create.noRecovery":
    "لا يوجد حساب Nyx ولا إعادة تعيين لكلمة المرور. كلمة المرور تفتح النسخة المخزّنة في هذا المتصفح فقط؛ النسخة الاحتياطية للمفتاح السري (يبدأ بالحرف S، 56 حرفاً) هي الطريقة الوحيدة لاستعادة المحفظة على جهاز آخر أو عند نسيان كلمة المرور.",
  "create.recoveryGuide": "اقرأ دليل الاستعادة",
  "create.createButton": "إنشاء محفظة جديدة",
  "create.importButton": "استيراد مفتاح سري حالي",
  "create.backupTitle": "محفظتك الجديدة — احفظ المفتاح السري الآن",
  "create.backupWarning":
    "هذه هي المرة الوحيدة التي يعرض فيها Nyx مفتاحك السري — لا يمكن عرضه أو تصديره لاحقاً حتى أثناء فتح المحفظة. أي شخص يملك هذا المفتاح يتحكم بالحساب. احفظ النسخة الاحتياطية في مكان آمن ومنفصل عن هذا الجهاز: بدونها يعني نسيان كلمة المرور أو فقدان الجهاز أو مسح بيانات المتصفح عدم إمكانية استعادة الأموال.",
  "create.publicKeyLabel": "المفتاح العام (شاركه لاستلام الأموال)",
  "create.secretKeyLabel": "المفتاح السري (لا تشاركه أبداً ولا تفقده أبداً)",
  "create.backupConfirmCheckbox": "لقد حفظت مفتاحي السري في مكان آمن.",
  "create.continue": "متابعة",
  "create.passwordTitleCreate": "اختر كلمة المرور",
  "create.passwordTitleImport": "استيراد المفتاح وحمايته",
  "create.importIntro":
    "الاستيراد يستعيد الحساب الذي يتحكم به هذا المفتاح السري ويستبدل أي محفظة مخزّنة في هذا المتصفح. اختر كلمة مرور لنسخة هذا المتصفح — لا يلزم أن تطابق أي كلمة مرور أخرى.",
  "create.secretKeyFieldLabel": "المفتاح السري",
  "create.secretKeyHint":
    "يبدأ بالحرف S ويتكون من 56 حرفاً. يتم تشفيره فوراً ولا يُخزّن أبداً كنص عادي.",
  "create.passwordLabel": "كلمة المرور",
  "create.passwordHint":
    "على الأقل {minLength} حرفاً. لا يمكن لـ Nyx إعادة تعيينها — إذا نسيتها، فالنسخة الاحتياطية للمفتاح السري فقط يمكنها استعادة الوصول بكلمة مرور جديدة.",
  "create.confirmPasswordLabel": "تأكيد كلمة المرور",
  "create.passwordMismatch": "كلمتا المرور غير متطابقتين.",
  "create.passwordTooShort": "اختر كلمة مرور من {minLength} حرفاً على الأقل.",
  "create.invalidSecretKey":
    "هذا ليس مفتاحاً سرياً صالحاً لشبكة Stellar (يبدأ بالحرف S، 56 حرفاً).",
  "create.lostGeneratedKey":
    "تم فقدان المفتاح المُولَّد. ابدأ من جديد لإنشاء محفظة جديدة.",
  "create.back": "رجوع",
  "create.encrypting": "جارٍ تشفير محفظتك…",
  "create.submitImport": "استيراد المحفظة",
  "create.submitCreate": "إنشاء المحفظة",
  "create.encryptionNote":
    "يجري التشفير داخل متصفحك (AES-GCM، 600,000 خطوة اشتقاق مفتاح)، ويستغرق ثانية أو ثانيتين.",
  "create.copy": "نسخ",
  "create.copied": "تم النسخ",
  "create.strengthLabel": "القوة: {label}",

  // Unlock screen (flagged for native-speaker review)
  "unlock.corruptedTitle": "بيانات المحفظة غير قابلة للقراءة",
  "unlock.corruptedBody":
    "بيانات المحفظة المخزّنة تالفة ولا يمكن فك تشفيرها، ولا تستطيع كلمة المرور إصلاحها. إذا كانت لديك نسخة احتياطية للمفتاح السري (يبدأ بالحرف S، 56 حرفاً)، فاستورده لاستعادة الحساب نفسه — سيؤدي ذلك لاستبدال البيانات التالفة. بدون تلك النسخة الاحتياطية لا يمكن استعادة المحفظة: لا يملك Nyx حساباً أو إعادة تعيين بالبريد أو تجاوزاً من الدعم.",
  "unlock.setupWallet": "إعداد محفظة",
  "unlock.title": "فتح قفل المحفظة",
  "unlock.storedAccount": "الحساب المخزّن:",
  "unlock.passwordLabel": "كلمة المرور",
  "unlock.unlocking": "جارٍ فتح القفل…",
  "unlock.unlockButton": "فتح القفل",
  "unlock.autoLockNote":
    "يبقى المفتاح في الذاكرة أثناء فتح القفل فقط ويُقفل تلقائياً بعد {minutes} دقائق من عدم النشاط أو عند إغلاق هذه التبويبة.",
  "unlock.forgotTitle": "نسيت كلمة المرور؟",
  "unlock.forgotBody":
    "لا يوجد بريد لإعادة التعيين أو رابط استعادة: لا يملك Nyx حساباً ولم يستلم كلمة مرورك أبداً. كلمة المرور تفتح النسخة المشفّرة المخزّنة في هذا المتصفح فقط. النسخة الاحتياطية للمفتاح السري (يبدأ بالحرف S، 56 حرفاً) هي الحساب نفسه — استورده لاستعادة الوصول واختيار كلمة مرور جديدة. بدون تلك النسخة لا يمكن استعادة المحفظة المقفلة.",
  "unlock.restoreWithBackup": "الاستعادة بالنسخة الاحتياطية للمفتاح السري",

  // Receive screen
  "receive.title": "الاستلام على {network}",
  "receive.minStartingBalance":
    "الحد الأدنى لرصيد البدء: {minimum} XLM (2 × {baseReserve} XLM احتياطي أساسي{estimatedSuffix}). رمز QR والعنوان أدناه عامان وآمنان للمشاركة.",
  "receive.estimatedSuffix": "، تقديري",
  "receive.refresh": "تحديث",
  "receive.fundWithFriendbot": "التمويل عبر Friendbot من لوحة التحكم",
  "receive.copyAddress": "نسخ العنوان",
  "receive.copied": "تم النسخ!",
  "receive.viewAccount": "عرض الحساب",
  "receive.stellarOnlyWarning":
    "أرسل أصول Stellar فقط إلى هذا العنوان. لا يمكن استعادة العملات من شبكات أخرى (Bitcoin، Ethereum، …) — شبكة Stellar هي الوحيدة التي يراها Nyx.",

  // Send flow
  "send.title": "إرسال",
  "send.assetLabel": "الأصل",
  "send.destinationLabel": "الوجهة",
  "send.amountLabel": "المبلغ",
  "send.memoLabel": "مذكرة (اختياري)",
  "send.reviewButton": "مراجعة الدفع",
  "send.confirmButton": "تأكيد وإرسال",
  "send.signingNote":
    "يوقّع Nyx بالمفتاح الموجود في هذا المتصفح فقط بعد تأكيدك لشاشة المراجعة.",

  // Trustlines & status & generic errors
  "trustlines.title": "خطوط الثقة",
  "trustlines.issuerWarning":
    "يُعرَّف الأصل برمزه ومُصدِره معاً. تحقّق من عنوان المُصدِر بالكامل قبل إضافة خط ثقة.",
  "status.title": "حالة الشبكة والتخزين",
  "error.generic": "حدث خطأ ما. يرجى المحاولة مرة أخرى.",
};

export const CATALOGUES: Record<LocaleCode, MessageCatalogue> = {
  en: EN_MESSAGES,
  ar: AR_MESSAGES,
};

export function isSupportedLocale(value: unknown): value is LocaleCode {
  return value === "en" || value === "ar";
}

export function getLocaleMeta(locale: LocaleCode): LocaleMeta {
  return LOCALE_META_MAP[locale] ?? LOCALE_META_MAP[DEFAULT_LOCALE];
}

export function getLocaleDirection(locale: LocaleCode): TextDirection {
  return getLocaleMeta(locale).dir;
}

export type TranslationParams = Record<string, string | number>;

/**
 * Look up `key` in `locale`, interpolating `{placeholder}` tokens.
 *
 * Missing or empty translations fall back to English (`EN_MESSAGES`) and emit
 * a dev-time warning so untranslated strings never ship silently as raw keys.
 */
export function translate(
  locale: LocaleCode,
  key: MessageKey,
  params?: TranslationParams,
  options: {
    catalogues?: Record<string, Partial<Record<MessageKey, string>>>;
    onMissingKey?: (info: { locale: string; key: MessageKey }) => void;
  } = {}
): string {
  const catalogues = options.catalogues ?? CATALOGUES;
  const active = catalogues[locale];
  let template = active?.[key];

  if (typeof template !== "string" || template.trim().length === 0) {
    if (locale !== DEFAULT_LOCALE) {
      options.onMissingKey?.({ locale, key });
      if (!options.onMissingKey && process.env.NODE_ENV !== "production") {
        console.error(
          `[i18n] Missing translation for "${key}" in locale "${locale}"; falling back to English.`
        );
      }
    }
    template = EN_MESSAGES[key];
  }

  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
    if (Object.prototype.hasOwnProperty.call(params, name)) {
      return String(params[name]);
    }
    return match;
  });
}

// ---------------------------------------------------------------------------
// Locale-aware display formatting (exact decimals; never mutates chain values)
// ---------------------------------------------------------------------------

/**
 * Format an exact decimal string (e.g. `"12345.0000007"`) for human display in
 * `locale` WITHOUT converting to JS `Number` (so precision is never lost and
 * trailing/exact decimals are preserved).
 *
 * IMPORTANT: Never pass the output of `formatDisplayAmount` into a Stellar
 * transaction builder — always submit the raw ASCII decimal string (`"12.5"`).
 */
export function formatDisplayAmount(decimalString: string, locale: LocaleCode): string {
  const trimmed = decimalString.trim();
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!match) return decimalString;

  const [, sign, intPart, fracPart] = match;
  const formatter = new Intl.NumberFormat(locale, {
    useGrouping: true,
    maximumFractionDigits: 0,
  });

  // Format integer part using BigInt so arbitrarily large amounts never lose precision.
  const formattedInt = formatter.format(BigInt(intPart));
  const prefix = sign === "-" ? "−" : "";

  if (!fracPart) return `${prefix}${formattedInt}`;

  // Determine the locale's decimal separator without rounding the fraction.
  const decPart =
    new Intl.NumberFormat(locale).formatToParts(1.1).find((p) => p.type === "decimal")
      ?.value ?? ".";
  // Format each fractional digit individually if locale uses non-ASCII digits,
  // preserving exact digit count and never rounding.
  const digitFmt = new Intl.NumberFormat(locale, { useGrouping: false });
  const formattedFrac = fracPart
    .split("")
    .map((d) => digitFmt.format(Number(d)))
    .join("");

  return `${prefix}${formattedInt}${decPart}${formattedFrac}`;
}

/** Format an ISO date/time string for display in `locale`. */
export function formatDisplayDate(
  isoString: string,
  locale: LocaleCode,
  options: Intl.DateTimeFormatOptions = {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }
): string {
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return isoString;
  return new Intl.DateTimeFormat(locale, options).format(parsed);
}

// ---------------------------------------------------------------------------
// Non-secret locale preference persistence
// ---------------------------------------------------------------------------

export interface LocaleStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function browserLocaleStorage(): LocaleStorageLike | null {
  try {
    if (typeof localStorage === "undefined") return null;
    void localStorage.length;
    return localStorage;
  } catch {
    return null;
  }
}

export function loadLocalePreference(
  storage: LocaleStorageLike | null = browserLocaleStorage()
): LocaleCode {
  if (!storage) return DEFAULT_LOCALE;
  try {
    const raw = storage.getItem(LOCALE_STORAGE_KEY);
    return isSupportedLocale(raw) ? raw : DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
}

export function saveLocalePreference(
  locale: LocaleCode,
  storage: LocaleStorageLike | null = browserLocaleStorage()
): void {
  if (!storage || !isSupportedLocale(locale)) return;
  try {
    storage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore private-mode / quota errors.
  }
}

export function applyLocaleToDocument(locale: LocaleCode): void {
  if (typeof document === "undefined") return;
  const meta = getLocaleMeta(locale);
  document.documentElement.lang = meta.code;
  document.documentElement.dir = meta.dir;
}
