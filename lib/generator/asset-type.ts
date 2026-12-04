// What kind of stock file this is, so the AI uses the right metadata rules (Adobe content types).
// A photo and an illustration look the same to the browser, so "image" lets the AI tell them apart.
export type AssetType = 'image' | 'vector' | 'video';

export function assetTypeOf(file: { isVideo?: boolean; isVector?: boolean } | null | undefined): AssetType {
  if (file?.isVideo) return 'video';
  if (file?.isVector) return 'vector';
  return 'image';
}
