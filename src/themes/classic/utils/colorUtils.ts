/**
 * Color utility functions for theme-aware color adjustments
 */

export type Theme = 'light' | 'dark';

/**
 * Converts a hex color to RGB values
 * @param hex - The hex color string (e.g., '#ff0000' or 'ff0000')
 * @returns RGB values as [r, g, b] or null if invalid
 */
export const hexToRgb = (hex: string): [number, number, number] | null => {
  const cleanHex = hex.replace('#', '');
  if (cleanHex.length !== 6) return null;

  const num = parseInt(cleanHex, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;

  return [r, g, b];
};

/**
 * Converts RGB values to hex color
 * @param r - Red value (0-255)
 * @param g - Green value (0-255)
 * @param b - Blue value (0-255)
 * @returns Hex color string
 */
export const rgbToHex = (r: number, g: number, b: number): string => {
  const toHex = (n: number) =>
    Math.round(Math.max(0, Math.min(255, n)))
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
};

/**
 * Converts RGB to HSL
 * @param r - Red value (0-255)
 * @param g - Green value (0-255)
 * @param b - Blue value (0-255)
 * @returns HSL values as [h, s, l] where h is 0-360, s and l are 0-1
 */
export const rgbToHsl = (
  r: number,
  g: number,
  b: number
): [number, number, number] => {
  r /= 255;
  g /= 255;
  b /= 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);

    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }

  return [h * 360, s, l];
};

/**
 * Converts HSL to RGB
 * @param h - Hue (0-360)
 * @param s - Saturation (0-1)
 * @param l - Lightness (0-1)
 * @returns RGB values as [r, g, b]
 */
export const hslToRgb = (
  h: number,
  s: number,
  l: number
): [number, number, number] => {
  h /= 360;

  const hueToRgb = (p: number, q: number, t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };

  let r: number, g: number, b: number;

  if (s === 0) {
    r = g = b = l; // achromatic
  } else {
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r = hueToRgb(p, q, h + 1 / 3);
    g = hueToRgb(p, q, h);
    b = hueToRgb(p, q, h - 1 / 3);
  }

  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
};

/**
 * Gets the current theme from the DOM and localStorage
 * @returns The current effective theme
 */
export const getCurrentTheme = (): 'light' | 'dark' => {
  if (typeof window === 'undefined') return 'dark';

  const dataTheme = document.documentElement.getAttribute('data-theme');
  const savedTheme = localStorage.getItem('theme');

  // Determine current theme based on priority
  if (dataTheme === 'dark' || dataTheme === 'light') {
    return dataTheme;
  }

  if (savedTheme === 'dark' || savedTheme === 'light') {
    return savedTheme;
  }

  // Default to dark theme
  return 'dark';
};

const processedSvgs = new WeakSet<Element>();
let svgColorObserverInitialized = false;

/**
 * Updates SVG special colors dynamically based on current theme.
 * Tracks already-processed SVG roots in a WeakSet so repeated calls skip work.
 * (and build-time fastSvgPlugin already injects classes statically!).
 */
export const updateSvgSpecialColors = (): void => {
  if (typeof window === 'undefined') return;

  const allSvgs = document.querySelectorAll(
    '.github-svg, .github-year-svg, .grid-svg'
  );

  for (let i = 0; i < allSvgs.length; i++) {
    const svg = allSvgs[i];
    if (processedSvgs.has(svg)) continue;
    processedSvgs.add(svg);

    const yellowElements = svg.querySelectorAll(
      '[fill="#FFFF00"], [fill="#ffff00"], [fill="yellow"], [stroke="#FFFF00"], [stroke="#ffff00"], [stroke="yellow"]'
    );
    const redElements = svg.querySelectorAll(
      '[fill="#FF0000"], [fill="#ff0000"], [fill="red"], [stroke="#FF0000"], [stroke="#ff0000"], [stroke="red"]'
    );

    for (let j = 0; j < yellowElements.length; j++) {
      const element = yellowElements[j];
      element.removeAttribute('fill');
      element.removeAttribute('stroke');
      element.classList.add('svg-special-color');
    }

    for (let j = 0; j < redElements.length; j++) {
      const element = redElements[j];
      element.removeAttribute('fill');
      element.removeAttribute('stroke');
      element.classList.add('svg-special-color2');
    }
  }
};

/**
 * @deprecated Use updateSvgSpecialColors instead
 * Updates GitHub SVG special colors dynamically based on current theme
 */
export const updateGithubSvgSpecialColors = updateSvgSpecialColors;

/**
 * Initializes SVG color adjustments idempotently (fixes duplicate MutationObserver leak).
 */
export const initSvgColorAdjustments = (): void => {
  updateSvgSpecialColors();
  if (svgColorObserverInitialized || typeof window === 'undefined') return;
  svgColorObserverInitialized = true;

  const observer = new MutationObserver((mutations) => {
    for (let i = 0; i < mutations.length; i++) {
      const mutation = mutations[i];
      if (
        mutation.type === 'attributes' &&
        mutation.attributeName === 'data-theme'
      ) {
        updateSvgSpecialColors();
        break;
      }
    }
  });

  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });
};

/**
 * @deprecated Use initSvgColorAdjustments instead
 * Initializes GitHub SVG color adjustments
 */
export const initGithubSvgColorAdjustments = initSvgColorAdjustments;
