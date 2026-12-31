/** 区分软件光栅化与硬件渲染，不能仅以创建 WebGL 上下文成功为准。 */
export function detectSoftwareRasterizer(renderer: string): boolean {
  return /swiftshader|llvmpipe|softpipe|lavapipe|software rasterizer|basic render driver|microsoft basic render/i.test(
    renderer
  );
}
