import { ExpectedError, report } from "~/errors/errors";

/** Reads what the browser keeps for this site. Where someone has blocked that, just looking already throws. */
export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch (error) {
    report(new ExpectedError("Could not read from the browser's storage.", { cause: error }));
    return null;
  }
}

/** Keeps something in this browser, or removes it. Says whether that worked. */
export function keepStored(key: string, value: string | null): boolean {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    return true;
  } catch (error) {
    report(new ExpectedError("Could not keep something in the browser's storage.", { cause: error }));
    return false;
  }
}
