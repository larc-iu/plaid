// How many sentences Analyze shows on a page: a person's own choice, kept in
// this browser for every document of the app, never on the server.

// The choices the select offers. The island's default (IgtEditor.PAGE_SIZE)
// is one of them.
export const PAGE_SIZES = [5, 10, 25, 50];

export const PAGE_SIZE_STORAGE_KEY = 'plaid_igt_analyze_page_size';

// The size this browser keeps, or null for none (or one that is not a
// choice, or storage that cannot be read).
export function readPageSize() {
  try {
    const n = Number(localStorage.getItem(PAGE_SIZE_STORAGE_KEY));
    return PAGE_SIZES.includes(n) ? n : null;
  } catch {
    return null;
  }
}

// Keep `size` for the next document opened. Storage that refuses it leaves
// the size for as long as this island lives.
export function writePageSize(size) {
  try {
    localStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(size));
  } catch {
    /* storage unavailable */
  }
}
