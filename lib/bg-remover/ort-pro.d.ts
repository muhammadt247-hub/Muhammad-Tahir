// "ort-pro" is onnxruntime-web 1.31 installed under a second name (see lib/bg-remover/birefnet.ts).
// Its type file only names "onnxruntime-web", so point the new name at the same types.
declare module "ort-pro/webgpu" {
  export * from "onnxruntime-web";
}
