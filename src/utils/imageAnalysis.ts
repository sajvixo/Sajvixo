export interface ImageMetrics {
  width: number;
  height: number;
  luminance: number;
}

export async function measureImageMetrics(url: string): Promise<ImageMetrics> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const width = img.naturalWidth || 1200;
      const height = img.naturalHeight || 900;
      let luminance = 0.5;

      try {
        const canvas = document.createElement('canvas');
        canvas.width = 24;
        canvas.height = 24;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, 24, 24);
          const pixels = ctx.getImageData(0, 0, 24, 24).data;
          let sum = 0;
          const count = pixels.length / 4;
          for (let i = 0; i < pixels.length; i += 4) {
            sum += (0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]) / 255;
          }
          luminance = Number((sum / count).toFixed(3));
        }
      } catch {
        // Fallback luminance if canvas tainted
      }

      resolve({ width, height, luminance });
    };
    img.onerror = () => resolve({ width: 1200, height: 900, luminance: 0.5 });
    img.src = url;
  });
}
