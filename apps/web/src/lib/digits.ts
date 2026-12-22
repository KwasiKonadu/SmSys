/** What an amount field keeps of what is typed or pasted: digits and one decimal point, so "GHS 1,500" becomes "1500". */
export const amountOnly = (text: string) => text.replace(/[^\d.]/g, "").replace(/^([^.]*\.)(.*)$/, (_, whole: string, rest: string) => whole + rest.replaceAll(".", ""));

/** An amount as it is shown in its field, with commas between the thousands: "1500.5" is "1,500.5". */
export const withCommas = (amount: string) => amount.replace(/^\d+/, (whole) => whole.replace(/\B(?=(\d{3})+$)/g, ","));

/**
 * Takes what was typed into a field that shows `withCommas`, and returns the amount without them. Adding a comma
 * moves what follows along, so the cursor is put back after the same digit it was after.
 */
export function typedAmount(input: HTMLInputElement) {
  const before = amountOnly(input.value.slice(0, input.selectionStart ?? input.value.length)).length;
  const amount = amountOnly(input.value);
  // Written now, not later, so nothing typed or selected in between is disturbed; React finds the value already right.
  input.value = withCommas(amount);
  let at = 0;
  for (let seen = 0; at < input.value.length && seen < before; at++) if (input.value[at] !== ",") seen++;
  if (document.activeElement === input) input.setSelectionRange(at, at);
  return amount;
}
