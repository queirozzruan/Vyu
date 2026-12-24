export function sharpenBalloon(
  context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, strength: number,
): void {
  if (strength <= 0 || width < 3 || height < 3) return;
  const pixels = context.getImageData(x, y, width, height);
  const result = new Uint8ClampedArray(pixels.data);
  const { data } = pixels;
  const stride = width * 4;
  const detail = (offset: number) => data[offset] -
    (data[offset - 4] + data[offset + 4] + data[offset - stride] + data[offset + stride]) / 4;

  for (let row = 1; row < height - 1; row++) {
    for (let column = 1; column < width - 1; column++) {
      const index = row * stride + column * 4;
      if (data[index + 3] !== 255 || data[index - 1] !== 255 || data[index + 7] !== 255 ||
          data[index - stride + 3] !== 255 || data[index + stride + 3] !== 255) continue;

      // Use luminance for the edge signal and apply the same correction to
      // each channel, without boosting scan noise or the transparent edge.
      const edge = .2126 * detail(index) + .7152 * detail(index + 1) + .0722 * detail(index + 2);
      if (Math.abs(edge) < 4) continue;
      const correction = Math.max(-18, Math.min(18, edge * strength));
      for (let channel = 0; channel < 3; channel++) result[index + channel] = data[index + channel] + correction;
    }
  }
  pixels.data.set(result);
  context.putImageData(pixels, x, y);
}
