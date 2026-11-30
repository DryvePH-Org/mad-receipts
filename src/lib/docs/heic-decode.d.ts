// heic-decode has no types of its own: the one call photo-convert.ts makes.
declare module "heic-decode" {
  export default function decode(input: { buffer: Uint8Array | ArrayBuffer }): Promise<{ width: number; height: number; data: Uint8ClampedArray }>;
}
