declare module "*.wasm" { const m: WebAssembly.Module; export default m; }
declare module "*.png" { const b: ArrayBuffer; export default b; }
