declare module "asset:*.js" {
  const text: string;
  export default text;
}
declare module "asset:*.css" {
  const text: string;
  export default text;
}
declare module "asset:*.woff2" {
  const bytes: Uint8Array;
  export default bytes;
}
declare module "*.css" {
  const text: string;
  export default text;
}
declare module "asset:*.md" {
  const text: string;
  export default text;
}
declare module "asset:*.webp" {
  const bytes: Uint8Array;
  export default bytes;
}
declare namespace JSX {
  interface IntrinsicElements {
    "frondback-form": { kind?: string; source?: string };
  }
}
