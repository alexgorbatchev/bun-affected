/** Git's name for a file of this content. */
export function gitBlob(content: string): string {
  const bytes = new TextEncoder().encode(content);
  return new Bun.CryptoHasher("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}
