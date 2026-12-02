/** Langues proposées pour l'email client, et langue par défaut selon le pays de vente. */

export const EMAIL_LANGUAGES = {
  fr: 'Français',
  en: 'Anglais',
  es: 'Espagnol',
  de: 'Allemand',
  it: 'Italien',
  pt: 'Portugais (Brésil)',
  ja: 'Japonais',
  zh: 'Chinois simplifié',
  ar: 'Arabe',
} as const

export type EmailLang = keyof typeof EMAIL_LANGUAGES

/** Langues où le modèle local (7B) traduit de façon moins sûre : relecture par un locuteur conseillée. */
export const FRAGILE_LANGS: ReadonlySet<EmailLang> = new Set(['ja', 'zh', 'ar'])

const COUNTRY_LANG: Record<string, EmailLang> = {
  France: 'fr',
  Allemagne: 'de',
  'Royaume-Uni': 'en',
  Espagne: 'es',
  Italie: 'it',
  'États-Unis': 'en',
  Brésil: 'pt',
  Mexique: 'es',
  Chine: 'zh',
  Japon: 'ja',
  Inde: 'en',
  'Émirats arabes unis': 'en',
}

export const defaultLang = (pays: string | null | undefined): EmailLang => (pays && COUNTRY_LANG[pays]) || 'en'
