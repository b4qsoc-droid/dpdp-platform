/**
 * Length rules for every password Better Auth sets: sign-up and password reset (auth.ts). Better Auth
 * enforces them on the server; the web forms import the same numbers for their field attributes, so the
 * browser and the server never disagree. A plain module with no imports: client components load it.
 */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;
