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
