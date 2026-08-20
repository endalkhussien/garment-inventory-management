/**
 * Guess Male / Ladies / Kids from article code prefix (k/l/m).
 */
export function categoryNameFromArticleCode(code: string): "Kids" | "Ladies" | "Male" {
  const c = code.trim().toLowerCase();
  if (c.startsWith("l")) return "Ladies";
  if (c.startsWith("m")) return "Male";
  return "Kids";
}

export function displayNameFromCode(code: string, knownName?: string | null) {
  const name = knownName?.trim();
  if (name) return name;
  return code.trim().toUpperCase();
}
