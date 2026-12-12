const CONCRETE_TRANSLATION_LANGUAGES = [
  { value: "zh-CN", title: "简体中文" },
  { value: "zh-TW", title: "繁体中文" },
  { value: "en", title: "English" },
  { value: "ja", title: "日本语" },
  { value: "ko", title: "한국어" },
  { value: "es", title: "Español" },
  { value: "fr", title: "Français" },
  { value: "de", title: "Deutsch" },
  { value: "ru", title: "Русский" },
  { value: "pt", title: "Português" },
  { value: "it", title: "Italiano" },
  { value: "nl", title: "Nederlands" },
  { value: "pl", title: "Polski" },
  { value: "uk", title: "Українська" },
  { value: "tr", title: "Türkçe" },
  { value: "ar", title: "العربية" },
  { value: "hi", title: "हिन्दी" },
  { value: "th", title: "ไทย" },
  { value: "vi", title: "Tiếng Việt" },
  { value: "id", title: "Bahasa Indonesia" },
  { value: "ms", title: "Bahasa Melayu" },
];

export const TRANSLATION_SOURCE_LANGUAGE_OPTIONS = [
  { value: "auto", title: "自动检测" },
  ...CONCRETE_TRANSLATION_LANGUAGES,
];

export const TRANSLATION_LANGUAGE_OPTIONS = [
  { value: "auto", title: "自动选择" },
  ...CONCRETE_TRANSLATION_LANGUAGES,
];
