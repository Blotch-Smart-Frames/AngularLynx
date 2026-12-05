import type { ElementRef } from '../../types/lynx';
import { getDocumentLanguage } from '../../lynx-element/quotes';

/**
 * The iOS shell's Sign in with Apple module (`AppleSignInModule.swift`), the
 * same one `LynxAppleSignIn` calls from the background thread. The generator
 * keeps it, and the `<apple-sign-in-button>` element beside it, only in an
 * app whose angular.json sets `signInWithApple`.
 */
const APPLE_SIGN_IN_MODULE = 'AngularLynxAppleSignIn';

/** The button's titles, as `type` picks them. */
export type AppleSignInButtonType = 'signIn' | 'continue' | 'signUp';

/** The button's colors, as `button-style` picks them. */
export type AppleSignInButtonStyle = 'black' | 'white' | 'whiteOutline';

/**
 * The titles Apple's guidelines allow, by `type`, in English, which a
 * language {@link TRANSLATED_TITLES} lacks draws.
 */
const TITLES: Readonly<Record<AppleSignInButtonType, string>> = {
  signIn: 'Sign in with Apple',
  continue: 'Continue with Apple',
  signUp: 'Sign up with Apple',
};

/**
 * The titles in every other language iOS's own button has, in `type`'s
 * order (`signIn`, `continue`, `signUp`), as iOS 27's AuthenticationServices
 * framework words them (its `Localizable.strings`). Apple's guidelines ask
 * for the title in the app's language, and an app shows the drawn button
 * beside iOS's: the same words keep them alike. Keyed by lowercase BCP 47
 * tag; a variant whose titles are its language's is left out (English's,
 * `es-419`), as {@link titlesFor} falls back to the language. `pt` is
 * Brazilian Portuguese, as on iOS, and `zh` Simplified Chinese.
 */
// The titles aren't words cspell knows.
// cspell:disable
const TRANSLATED_TITLES: Readonly<
  Record<
    string,
    readonly [signIn: string, continueWith: string, signUp: string]
  >
> = {
  ar: [
    'تسجيل الدخول باستخدام Apple',
    'الاستمرار باستخدام Apple',
    'التسجيل باستخدام Apple',
  ],
  bg: ['Вход с Apple', 'Продължете с Apple', 'Регистрирайте се с Apple'],
  bn: ['Apple দিয়ে সাইন ইন করুন', 'Apple দিয়ে চালিয়ে যান', 'Apple দিয়ে সাইন আপ করুন'],
  ca: [
    'Inicia la sessió amb Apple',
    'Continua amb Apple',
    'Registra\u2011t’hi amb Apple',
  ],
  cs: [
    'Přihlášení přes Apple',
    'Pokračovat přes Apple',
    'Zaregistrovat se přes Apple',
  ],
  da: ['Log ind med Apple', 'Fortsæt med Apple', 'Tilmeld dig med Apple'],
  de: ['Mit Apple anmelden', 'Mit Apple fortfahren', 'Mit Apple anmelden'],
  el: ['Σύνδεση μέσω Apple', 'Συνέχεια μέσω Apple', 'Εγγραφή μέσω Apple'],
  es: [
    'Iniciar sesión con Apple',
    'Continuar con Apple',
    'Registrarse con Apple',
  ],
  fi: ['Kirjaudu sisään Applella', 'Jatka Applella', 'Rekisteröidy Applella'],
  fr: [
    'Se connecter avec Apple',
    'Continuer avec Apple',
    'S’inscrire avec Apple',
  ],
  'fr-ca': [
    'Connexion avec Apple',
    'Continuer avec Apple',
    'Inscription avec Apple',
  ],
  gu: [
    'Apple દ્વારા સાઇન ઇન કરો',
    'Apple સાથે આગળ વધો',
    'Apple દ્વારા સાઇન અપ કરો',
  ],
  he: ['התחברות באמצעות Apple', 'המשך עם Apple', 'הרשמה באמצעות Apple'],
  hi: ['Apple से साइन इन करें', 'Apple से जारी रखें', 'Apple से साइन अप करें'],
  hr: [
    'Prijava s Appleom',
    'Nastavi koristeći Apple',
    'Registracija s Appleom',
  ],
  hu: [
    'Bejelentkezés az Apple-lel',
    'Folytatás az Apple-lel',
    'Regisztráció az Apple-lel',
  ],
  id: ['Masuk dengan Apple', 'Lanjutkan dengan Apple', 'Daftar dengan Apple'],
  it: ['Accedi con Apple', 'Continua con Apple', 'Iscriviti con Apple'],
  ja: ['Appleでサインイン', 'Appleで続ける', 'Appleで登録'],
  kk: [
    'Apple арқылы жүйеге кіру',
    'Apple арқылы жалғастыру',
    'Apple арқылы жүйеге кіру',
  ],
  kn: ['Apple ಮೂಲಕ ಸೈನ್ ಇನ್ ಮಾಡಿ', 'Apple ಮೂಲಕ ಮುಂದುವರಿಯಿರಿ', 'Apple ಮೂಲಕ ಸೈನ್ ಇನ್ ಮಾಡಿ'],
  ko: ['Apple로 로그인', 'Apple로 계속하기', 'Apple로 등록'],
  lt: [
    'Prisijungti naudojant „Apple“',
    'Tęsti naudojant „Apple“',
    'Užsiregistruoti naudojant „Apple“',
  ],
  ml: [
    'Apple ഉപയോഗിച്ച് സൈൻ ഇൻ ചെയ്യൂ',
    'Apple ഉപയോഗിച്ച് തുടരൂ',
    'Apple ഉപയോഗിച്ച് സൈൻ-അപ്പ് ചെയ്യൂ',
  ],
  mr: ['Apple सह साइन इन करा', 'Apple सह चालू ठेवा', 'Apple सह साइन अप करा'],
  ms: [
    'Daftar masuk dengan Apple',
    'Teruskan dengan Apple',
    'Daftar dengan Apple',
  ],
  nl: ['Log in met Apple', 'Ga door met Apple', 'Meld je aan met Apple'],
  no: ['Logg på med Apple', 'Fortsett med Apple', 'Registrer deg med Apple'],
  or: ['Apple ସହ ସାଇନ୍ ଇନ୍ କରନ୍ତୁ', 'Apple ସହିତ ଜାରି ରଖନ୍ତୁ', 'Apple ରେ ସାଇନ୍ ଅପ୍ କରନ୍ତୁ'],
  pa: ['Apple ਨਾਲ ਸਾਈਨ ਇਨ ਕਰੋ', 'Apple ਨਾਲ ਜਾਰੀ ਰੱਖੋ', 'Apple ਨਾਲ ਸਾਈਨ ਅੱਪ ਕਰੋ'],
  pl: [
    'Zaloguj się, używając konta Apple',
    'Kontynuuj, używając konta Apple',
    'Zarejestruj się, używając konta Apple',
  ],
  pt: [
    'Iniciar Sessão com a Apple',
    'Continuar com a Apple',
    'Registre-se com a Apple',
  ],
  'pt-pt': [
    'Iniciar sessão com a Apple',
    'Continuar com a Apple',
    'Registar\u2011se com a Apple',
  ],
  ro: [
    'Autentificare cu Apple',
    'Continuați cu Apple',
    'Înscrieți\u2011vă cu Apple',
  ],
  ru: [
    'Вход с\u00a0Apple',
    'Продолжить с\u00a0Apple',
    'Зарегистрироваться с Apple',
  ],
  sk: [
    'Prihlásenie cez Apple',
    'Pokračovať cez Apple',
    'Registrácia cez Apple',
  ],
  sl: [
    'Vpis z računom\u00a0Apple',
    'Nadaljuj z računom\u00a0Apple',
    'Prijavi se za Apple',
  ],
  sv: ['Logga in med Apple', 'Fortsätt med Apple', 'Registrera dig med Apple'],
  ta: ['Apple மூலம் உள்நுழையவும்', 'Apple மூலம் தொடர்க', 'Apple மூலம் பதிவு பெறுக'],
  te: ['Appleతో సైన్ ఇన్ చేయండి', 'Appleతో కొనసాగించండి', 'Appleతో సైన్ అప్ చేయండి'],
  th: ['ลงชื่อเข้าด้วย Apple', 'ดำเนินการต่อด้วย Apple', 'สมัครใช้ด้วย Apple'],
  tr: ['Apple ile Giriş Yapın', 'Apple ile Devam Et', 'Apple ile Kaydol'],
  uk: ['Вхід з\u00a0Apple', 'Використати Apple', 'Реєстрація з Apple'],
  ur: [
    '\u200fApple سے سائن اِن کریں',
    '\u200fApple سے جاری رکھیں',
    '\u200fApple سے سائن اپ کریں',
  ],
  vi: ['Đăng nhập bằng Apple', 'Tiếp tục bằng Apple', 'Đăng ký bằng Apple'],
  zh: ['通过Apple登录', '通过Apple继续', '通过Apple注册'],
  'zh-hk': ['使用Apple登入', '使用Apple繼續', '使用Apple註冊'],
  'zh-tw': ['使用Apple登入', '透過Apple繼續', '使用Apple註冊'],
};
// cspell:enable

/**
 * Tags written for a language {@link TRANSLATED_TITLES} keys under another:
 * Norwegian's two written forms (`nb`, `nn`), which iOS has as `no`, and
 * Traditional Chinese by its script, which iOS has by region.
 */
const TITLE_ALIASES: Readonly<Record<string, string>> = {
  nb: 'no',
  nn: 'no',
  'zh-hant': 'zh-tw',
  'zh-mo': 'zh-hk',
  'zh-hant-hk': 'zh-hk',
  'zh-hant-mo': 'zh-hk',
};

const TYPE_INDEX: Readonly<Record<AppleSignInButtonType, 0 | 1 | 2>> = {
  signIn: 0,
  continue: 1,
  signUp: 2,
};

const hasOwn = (object: object, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(object, key);

/**
 * `type`'s title in `language`, a BCP 47 tag such as `fr`, `fr-CA` or
 * `zh-Hant-TW`, matched without case: its own entry, or the nearest with
 * fewer parts (`de-CH` draws `de`'s), or English, as quotesFor matches a
 * `<q>`'s language.
 */
const titlesFor = (language: string, type: AppleSignInButtonType): string => {
  // Locale ids sometimes use `_` (`fr_CA`), as Android's and ICU's do.
  let tag = language.trim().toLowerCase().replace(/_/g, '-');
  while (tag) {
    // Own keys only: a tag such as `constructor` must not find Object's.
    const key = hasOwn(TITLE_ALIASES, tag) ? TITLE_ALIASES[tag]! : tag;
    if (hasOwn(TRANSLATED_TITLES, key)) {
      return TRANSLATED_TITLES[key]![TYPE_INDEX[type]];
    }
    const end = tag.lastIndexOf('-');
    tag = end < 0 ? '' : tag.slice(0, end);
  }
  return TITLES[type];
};

/**
 * The colors of each style, as Apple's guidelines give them: a black button
 * with a white logo and title, a white one with a black logo and title, and
 * a white one outlined in black.
 */
const STYLES: Readonly<
  Record<
    AppleSignInButtonStyle,
    { readonly background: string; readonly foreground: string }
  >
> = {
  black: { background: '#000000', foreground: '#ffffff' },
  white: { background: '#ffffff', foreground: '#000000' },
  whiteOutline: { background: '#ffffff', foreground: '#000000' },
};

/**
 * ASAuthorizationAppleIDButton's corner radius until `corner-radius` sets
 * one, so the drawn button has the same corners as the native one.
 */
const DEFAULT_CORNER_RADIUS = 6;

/**
 * The Apple logo, in a 24 × 24 box, as Apple's guidelines put it beside the
 * title. Its path is Simple Icons' `apple` (CC0).
 */
const LOGO_PATH =
  'M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701';

const logoSvg = (color: string): string =>
  `<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path fill="${color}" d="${LOGO_PATH}"/></svg>`;

/** The native elements a drawn button is made of. */
type DrawnButton = {
  /** Fills the element, with the button's color, corners and outline. */
  readonly face: ElementRef;
  readonly logo: ElementRef;
  readonly title: ElementRef;
  readonly titleText: ElementRef;
};

/**
 * A drawn button's parts, read from the native tree: the element holds the
 * face, which holds the logo and then the title, which holds its raw text.
 * Read rather than kept in a map, since native refs must not be map or set
 * keys (hashing one crashes the Lepus engine, see LynxDocument.createComment),
 * and an id-keyed map would outlive the element. `null` for iOS's button,
 * which is its own tag and has no children.
 */
const drawnButtonOf = (element: ElementRef): DrawnButton | null => {
  if (__GetTag(element) === 'apple-sign-in-button') return null;
  const face = __FirstElement(element);
  const logo = face && __FirstElement(face);
  const title = logo && __NextElement(logo);
  const titleText = title && __FirstElement(title);
  return face && logo && title && titleText
    ? { face, logo, title, titleText }
    : null;
};

/**
 * Whether this host has the native button: the iOS shell registers it with
 * its Sign in with Apple module, so the module answering for it on the main
 * thread, where Angular runs, means the element is there. Lynx gives a host
 * without the module (Android, Lynx Explorer, an iOS app built without
 * `signInWithApple`) no module, or one whose calls answer nothing. Asked for
 * each button rather than once: buttons are few, and the testing library
 * takes the module away and back between tests.
 */
const shellHasButton = (): boolean => {
  const lynxGlobal = (globalThis as { lynx?: { module?: unknown } }).lynx;
  if (typeof lynxGlobal?.module !== 'function') return false;
  try {
    const module = (
      lynxGlobal.module as (
        name: string,
      ) => { invoke?: (method: string) => unknown } | undefined
    )(APPLE_SIGN_IN_MODULE);
    if (typeof module?.invoke !== 'function') return false;
    const answer = module.invoke('button') as { available?: unknown } | null;
    return answer?.available === true;
  } catch {
    return false;
  }
};

/**
 * `<apple-sign-in-button>`, the button that starts Sign in with Apple, drawn
 * to Apple's guidelines. In an iOS app built with angular.json's
 * `signInWithApple` it's iOS's own `ASAuthorizationAppleIDButton`
 * (`AppleSignInButton.swift`), which follows the system's language.
 *
 * Elsewhere (Android, the web preview, Lynx Explorer, an iOS app without the
 * option) nothing is registered for the tag, and on Android an element
 * nothing is registered for stops the elements after it rendering. So there
 * the runtime draws the button itself, with the same titles, colors, logo
 * and corners: a view holding a face that fills it, the logo and the title.
 * Android's sign-in goes through Apple's web flow, where Apple's guidelines
 * ask for the same button. Its title is in the app's `LOCALE_ID`, in the
 * words iOS's button uses (see TRANSLATED_TITLES).
 *
 * Like the native button, it has no size of its own: the app gives it one,
 * and it takes no children.
 */
export const createAppleSignInButtonElement = (pageId: number): ElementRef => {
  if (!__WEB__ && shellHasButton()) {
    return __CreateElement('apple-sign-in-button', pageId);
  }
  const element = __CreateView(pageId);
  const face = __CreateView(pageId);
  const logo = __CreateElement('svg', pageId);
  const title = __CreateText(pageId);
  const titleText = __CreateRawText('');
  __AppendElement(title, titleText);
  __AppendElement(face, logo);
  __AppendElement(face, title);
  __AppendElement(element, face);
  // A screen reader reads the face as one button, as it does iOS's.
  __SetAttribute(face, 'accessibility-element', true);
  __SetAttribute(face, 'accessibility-traits', 'button');
  updateAppleSignInButton(element, null);
  return element;
};

const pick = <T extends string>(
  value: unknown,
  choices: Readonly<Record<T, unknown>>,
  fallback: T,
): T =>
  typeof value === 'string' &&
  Object.prototype.hasOwnProperty.call(choices, value)
    ? (value as T)
    : fallback;

/**
 * Draws a drawn button as its attributes ask: `type`, `button-style` and
 * `corner-radius`. LynxElement calls it whenever one of them changes, and
 * when it rebuilds the element, whose new parts start as a plain black
 * "Sign in with Apple". A native button reads the attributes itself, so
 * this leaves it alone.
 */
export const updateAppleSignInButton = (
  element: ElementRef,
  attributes: ReadonlyMap<string, unknown> | null,
): void => {
  const drawn = drawnButtonOf(element);
  if (!drawn) return;
  const type = pick<AppleSignInButtonType>(
    attributes?.get('type'),
    TITLES,
    'signIn',
  );
  const style = pick<AppleSignInButtonStyle>(
    attributes?.get('button-style'),
    STYLES,
    'black',
  );
  const radius = Number(attributes?.get('corner-radius'));
  const cornerRadius =
    Number.isFinite(radius) && radius >= 0 ? radius : DEFAULT_CORNER_RADIUS;
  const { background, foreground } = STYLES[style];
  const outline =
    style === 'whiteOutline'
      ? `border-width:1px;border-style:solid;border-color:${foreground};`
      : '';
  // The face fills the element rather than being it, so the app's own style
  // on the element (its size, margins, position) and the button's look never
  // overwrite each other.
  __SetInlineStyles(
    drawn.face,
    'position:absolute;left:0px;top:0px;right:0px;bottom:0px;' +
      'display:flex;flex-direction:row;align-items:center;justify-content:center;' +
      `background-color:${background};border-radius:${cornerRadius}px;${outline}`,
  );
  // The logo is about as tall as the title, nudged up as Apple's is, since
  // its leaf rises above the letters.
  __SetInlineStyles(
    drawn.logo,
    'width:17px;height:17px;margin-right:5px;margin-bottom:3px;',
  );
  __SetAttribute(drawn.logo, 'content', logoSvg(foreground));
  __SetInlineStyles(
    drawn.title,
    `color:${foreground};font-size:17px;font-weight:600;`,
  );
  // The app's LOCALE_ID, which the renderer factory records before any
  // element is made, and which doesn't change while the app runs.
  const title = titlesFor(getDocumentLanguage(), type);
  __SetAttribute(drawn.titleText, 'text', title);
  __SetAttribute(drawn.face, 'accessibility-label', title);
};
