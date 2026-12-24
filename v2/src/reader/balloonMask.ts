interface BalloonMask {
  x: number;
  y: number;
  width: number;
  height: number;
  alpha: Uint8Array;
}

const DIRECTIONS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const SEED_DIRECTIONS = [...DIRECTIONS, [1, 1], [1, -1], [-1, 1], [-1, -1]];

export function findBalloon(image: ImageData, clickX: number, clickY: number, radius: number): BalloonMask | null {
  const { width, height, data } = image;
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  const light = (index: number) => {
    const pixel = index * 4;
    return data[pixel + 3] > 128 &&
      0.2126 * data[pixel] + 0.7152 * data[pixel + 1] + 0.0722 * data[pixel + 2] >= 172;
  };

  function component(seedX: number, seedY: number): BalloonMask | null {
    if (seedX < 0 || seedY < 0 || seedX >= width || seedY >= height) return null;
    const seed = seedY * width + seedX;
    if (visited[seed] || !light(seed)) return null;

    let length = 1;
    queue[0] = seed;
    visited[seed] = 1;
    let left = seedX;
    let right = seedX;
    let top = seedY;
    let bottom = seedY;

    for (let i = 0; i < length; i++) {
      const index = queue[i];
      const x = index % width;
      const y = Math.floor(index / width);
      left = Math.min(x, left);
      right = Math.max(x, right);
      top = Math.min(y, top);
      bottom = Math.max(y, bottom);
      for (const [dx, dy] of DIRECTIONS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const neighbor = ny * width + nx;
        if (!visited[neighbor] && light(neighbor)) {
          visited[neighbor] = 1;
          queue[length++] = neighbor;
        }
      }
    }

    if (left < 1 || top < 1 || right >= width - 1 || bottom >= height - 1 ||
        clickX < left || clickX > right || clickY < top || clickY > bottom) return null;
    const w = right - left + 3;
    const h = bottom - top + 3;
    if (w < 15 || h < 12 || w * h > width * height * .24 || length < w * h * .30) return null;
    left--;
    top--;

    // Flood from outside the outline. Unreached holes are the lettering and
    // interior details, which should remain visible in the cutout.
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < length; i++) {
      const index = queue[i];
      mask[(Math.floor(index / width) - top) * w + index % width - left] = 255;
    }
    const outside = new Int32Array(mask.length);
    let outsideLength = 1;
    mask[0] = 1;
    for (let i = 0; i < outsideLength; i++) {
      const index = outside[i];
      const x = index % w;
      const y = Math.floor(index / w);
      for (const [dx, dy] of DIRECTIONS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const neighbor = ny * w + nx;
        if (mask[neighbor] === 0) {
          mask[neighbor] = 1;
          outside[outsideLength++] = neighbor;
        }
      }
    }
    const inside = mask.length - outsideLength;
    if (mask[(clickY - top) * w + clickX - left] === 1 || inside - length < Math.max(5, inside * .006)) return null;
    for (let index = 0; index < mask.length; index++) {
      mask[index] = mask[index] === 1 ? 0 : 255;
    }
    return { x: left, y: top, width: w, height: h, alpha: mask };
  }

  const direct = component(clickX, clickY);
  if (direct) return direct;
  for (let distance = 3; distance <= radius; distance += 3) {
    for (const [dx, dy] of SEED_DIRECTIONS) {
      const found = component(clickX + dx * distance, clickY + dy * distance);
      if (found) return found;
    }
  }
  return null;
}
