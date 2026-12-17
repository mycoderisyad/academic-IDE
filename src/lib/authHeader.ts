/**
 * Set on a 401 that means "sign in", to tell it apart from a 401 about the
 * SubQ key. No Node imports here: both the browser and the server use this file.
 */
export const AUTH_HEADER = "x-auth-required";
