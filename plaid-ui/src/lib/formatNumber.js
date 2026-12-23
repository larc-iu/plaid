import { locale } from './formatTime.js';

/** A count as the interface writes it: "1,200" in English, "1 200" in French. */
export const formatNumber = (n) => n.toLocaleString(locale());
