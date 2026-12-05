import { useEffect, useRef, useState } from 'react';
import { Eye, Layers, Move, Sparkles } from 'lucide-react';
import { buildDepthHeatmapRgba, computeFocusDepthMap } from '../utils/depthParallax';

interface DepthParallaxCanvasProps {
  src: string;
  alt: string;
  /** Render compact embedded canvas (e.g. inside Slideshow Studio) without toolbar chrome. */
  compact?: boolean;
  /** Fit behavior inside container. */
  objectFit?: 'contain' | 'cover';
  /** Start gentle figure-8 breathing automatically. */
  defaultBreathe?: boolean;
  /** Initial displacement strength multiplier (0.4 .. 2.0). */
  defaultIntensity?: number;
  className?: string;
}

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  v_uv.y = 1.0 - v_uv.y;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
precision mediump float;
uniform sampler2D u_image;
uniform sampler2D u_depth;
uniform vec2 u_offset;
uniform float u_overscan;
uniform float u_showDepth;
varying vec2 v_uv;

void main() {
  vec2 baseUv = (v_uv - 0.5) / u_overscan + 0.5;
  // Two-step ray-march refinement reduces halo around sharp petals
  float d0 = texture2D(u_depth, clamp(baseUv, 0.0, 1.0)).r;
  vec2 uv1 = baseUv - (d0 - 0.45) * u_offset * 0.65;
  float d1 = texture2D(u_depth, clamp(uv1, 0.0, 1.0)).r;
  float depth = mix(d0, d1, 0.6);
  vec2 displaced = clamp(baseUv - (depth - 0.45) * u_offset, 0.002, 0.998);

  if (u_showDepth > 0.5) {
    vec3 col;
    if (depth < 0.5) {
      col = mix(vec3(0.086, 0.090, 0.110), vec3(0.549, 0.420, 0.196), depth * 2.0);
    } else {
      col = mix(vec3(0.549, 0.420, 0.196), vec3(0.980, 0.953, 0.878), (depth - 0.5) * 2.0);
    }
    gl_FragColor = vec4(col, 1.0);
    return;
  }

  gl_FragColor = texture2D(u_image, displaced);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export function DepthParallaxCanvas({
  src,
  alt,
  compact = false,
  objectFit = 'contain',
  defaultBreathe = true,
  defaultIntensity = 1.0,
  className = '',
}: DepthParallaxCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const [ready, setReady] = useState(false);
  const [engineLabel, setEngineLabel] = useState<'WebGL' | '2D Layers'>('WebGL');
  const [separationPct, setSeparationPct] = useState<number | null>(null);
  const [breathe, setBreathe] = useState(defaultBreathe);
  const [intensity, setIntensity] = useState(defaultIntensity);
  const [showDepth, setShowDepth] = useState(false);
  const [gyroEnabled, setGyroEnabled] = useState(false);

  // Refs synced into the on-demand render loop without tearing down textures
  const breatheRef = useRef(breathe);
  const intensityRef = useRef(intensity);
  const showDepthRef = useRef(showDepth);
  const targetRef = useRef({ x: 0, y: 0 });
  const currentRef = useRef({ x: 0, y: 0 });
  const pointerActiveRef = useRef(false);
  const scheduleRenderRef = useRef<() => void>(() => {});

  useEffect(() => {
    breatheRef.current = breathe;
    scheduleRenderRef.current();
  }, [breathe]);

  useEffect(() => {
    intensityRef.current = intensity;
    scheduleRenderRef.current();
  }, [intensity]);

  useEffect(() => {
    showDepthRef.current = showDepth;
    scheduleRenderRef.current();
  }, [showDepth]);

  useEffect(() => {
    let cancelled = false;
    let rafId = 0;
    let glCleanup: (() => void) | null = null;
    setReady(false);

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';

    img.onload = () => {
      if (cancelled) return;
      const canvas = canvasRef.current;
      if (!canvas) return;

      const natW = img.naturalWidth || 1;
      const natH = img.naturalHeight || 1;
      // Cap internal render resolution for instant 60fps interaction on all GPUs
      const maxDim = compact ? 960 : 1280;
      const scale = Math.min(1, maxDim / Math.max(natW, natH));
      const renderW = Math.max(16, Math.round(natW * scale));
      const renderH = Math.max(16, Math.round(natH * scale));
      canvas.width = renderW;
      canvas.height = renderH;

      // 1. Compute focus + color-salience depth map on a crisp 128px proxy
      const depthMax = 128;
      const dScale = Math.min(1, depthMax / Math.max(natW, natH));
      const dW = Math.max(12, Math.round(natW * dScale));
      const dH = Math.max(12, Math.round(natH * dScale));
      const proxy = document.createElement('canvas');
      proxy.width = dW;
      proxy.height = dH;
      const pCtx = proxy.getContext('2d', { willReadFrequently: true });
      if (!pCtx) return;
      pCtx.drawImage(img, 0, 0, dW, dH);
      const imgData = pCtx.getImageData(0, 0, dW, dH);
      const depthRes = computeFocusDepthMap(imgData.data, dW, dH);
      setSeparationPct(Math.round(depthRes.separation * 100));

      // Build grayscale RGBA depth canvas for WebGL / 2D fallback
      const depthCanvas = document.createElement('canvas');
      depthCanvas.width = dW;
      depthCanvas.height = dH;
      const dCtx = depthCanvas.getContext('2d');
      if (dCtx) {
        const dRgba = dCtx.createImageData(dW, dH);
        for (let i = 0; i < depthRes.data.length; i++) {
          const v = depthRes.data[i];
          const o = i * 4;
          dRgba.data[o] = v;
          dRgba.data[o + 1] = v;
          dRgba.data[o + 2] = v;
          dRgba.data[o + 3] = 255;
        }
        dCtx.putImageData(dRgba, 0, 0);
      }

      // 2. Prefer WebGL displacement shader; fall back gracefully to 3-plane Canvas 2D
      let drawFrame: (ox: number, oy: number) => void;
      const gl = canvas.getContext('webgl', {
        alpha: false,
        antialias: true,
        preserveDrawingBuffer: true,
        powerPreference: 'default',
      });

      if (gl) {
        const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
        const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
        const prog = vs && fs ? gl.createProgram() : null;
        if (prog && vs && fs) {
          gl.attachShader(prog, vs);
          gl.attachShader(prog, fs);
          gl.linkProgram(prog);
        }

        if (prog && gl.getProgramParameter(prog, gl.LINK_STATUS)) {
          setEngineLabel('WebGL');
          gl.useProgram(prog);

          const buf = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, buf);
          gl.bufferData(
            gl.ARRAY_BUFFER,
            new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
            gl.STATIC_DRAW
          );
          const posLoc = gl.getAttribLocation(prog, 'a_pos');
          gl.enableVertexAttribArray(posLoc);
          gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

          const makeTex = (unit: number, source: TexImageSource) => {
            const tex = gl.createTexture();
            gl.activeTexture(gl.TEXTURE0 + unit);
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
            return tex;
          };

          const texImg = makeTex(0, img);
          const texDepth = makeTex(1, depthCanvas);
          gl.uniform1i(gl.getUniformLocation(prog, 'u_image'), 0);
          gl.uniform1i(gl.getUniformLocation(prog, 'u_depth'), 1);
          const uOffset = gl.getUniformLocation(prog, 'u_offset');
          const uOverscan = gl.getUniformLocation(prog, 'u_overscan');
          const uShowDepth = gl.getUniformLocation(prog, 'u_showDepth');

          gl.viewport(0, 0, renderW, renderH);

          drawFrame = (ox, oy) => {
            const amp = 0.032 * intensityRef.current;
            const overscan = 1 + amp * 1.9;
            gl.uniform2f(uOffset, ox * amp, oy * amp);
            gl.uniform1f(uOverscan, overscan);
            gl.uniform1f(uShowDepth, showDepthRef.current ? 1.0 : 0.0);
            gl.drawArrays(gl.TRIANGLES, 0, 6);
          };

          glCleanup = () => {
            gl.deleteTexture(texImg);
            gl.deleteTexture(texDepth);
            gl.deleteBuffer(buf);
            gl.deleteProgram(prog);
            if (vs) gl.deleteShader(vs);
            if (fs) gl.deleteShader(fs);
          };
        } else {
          drawFrame = build2DFallback(canvas, img, depthRes.data, dW, dH, renderW, renderH);
          setEngineLabel('2D Layers');
        }
      } else {
        drawFrame = build2DFallback(canvas, img, depthRes.data, dW, dH, renderW, renderH);
        setEngineLabel('2D Layers');
      }

      // 3. On-demand spring + optional breathe loop (halts cleanly when idle)
      const startTime = performance.now();
      let running = false;
      const tick = (now: number) => {
        if (cancelled) return;
        let tx = targetRef.current.x;
        let ty = targetRef.current.y;
        if (breatheRef.current && !pointerActiveRef.current) {
          const elapsed = (now - startTime) / 1000;
          tx = Math.sin(elapsed * 0.85) * 0.68;
          ty = Math.sin(elapsed * 1.25) * 0.36;
        }
        const cur = currentRef.current;
        cur.x += (tx - cur.x) * 0.14;
        cur.y += (ty - cur.y) * 0.14;

        drawFrame(cur.x, cur.y);

        const settled = Math.abs(tx - cur.x) < 0.002 && Math.abs(ty - cur.y) < 0.002;
        if (breatheRef.current || pointerActiveRef.current || !settled) {
          rafId = requestAnimationFrame(tick);
        } else {
          running = false;
        }
      };

      scheduleRenderRef.current = () => {
        if (cancelled) return;
        if (!running) {
          running = true;
          rafId = requestAnimationFrame(tick);
        }
      };

      // Render initial frame immediately
      drawFrame(0, 0);
      setReady(true);
      if (breatheRef.current) {
        scheduleRenderRef.current();
      }
    };

    img.src = src;

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      scheduleRenderRef.current = () => {};
      glCleanup?.();
    };
  }, [src, compact]);

  // Mobile gyroscope tilt support
  useEffect(() => {
    if (!gyroEnabled) return;
    const onOrient = (e: DeviceOrientationEvent) => {
      if (e.gamma === null || e.beta === null) return;
      const nx = Math.max(-1, Math.min(1, e.gamma / 28));
      const ny = Math.max(-1, Math.min(1, (e.beta - 42) / 28));
      pointerActiveRef.current = true;
      targetRef.current = { x: nx, y: ny };
      scheduleRenderRef.current();
    };
    window.addEventListener('deviceorientation', onOrient);
    return () => window.removeEventListener('deviceorientation', onOrient);
  }, [gyroEnabled]);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    pointerActiveRef.current = true;
    targetRef.current = {
      x: Math.max(-1, Math.min(1, nx)),
      y: Math.max(-1, Math.min(1, ny)),
    };
    scheduleRenderRef.current();
  };

  const handlePointerLeave = () => {
    pointerActiveRef.current = false;
    targetRef.current = { x: 0, y: 0 };
    scheduleRenderRef.current();
  };

  const toggleGyro = async () => {
    if (gyroEnabled) {
      setGyroEnabled(false);
      pointerActiveRef.current = false;
      return;
    }
    const devOrient = DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof devOrient?.requestPermission === 'function') {
      try {
        const res = await devOrient.requestPermission();
        if (res === 'granted') setGyroEnabled(true);
      } catch {
        setGyroEnabled(false);
      }
    } else if ('DeviceOrientationEvent' in window) {
      setGyroEnabled(true);
    }
  };

  return (
    <div
      ref={containerRef}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      data-testid="depth-parallax-viewer"
      className={`relative flex flex-col items-center justify-center select-none ${className}`}
    >
      <div
        className={`relative overflow-hidden ${
          compact
            ? 'h-full w-full'
            : 'rounded-xl border border-white/15 shadow-2xl bg-[#100F0D]'
        }`}
      >
        <canvas
          ref={canvasRef}
          role="img"
          aria-label={`Interactive 3D depth parallax view of ${alt}`}
          className={
            compact
              ? `h-full w-full block ${objectFit === 'cover' ? 'object-cover' : 'object-contain'}`
              : 'max-h-[64vh] max-w-[84vw] block object-contain cursor-grab'
          }
        />

        {!ready && (
          <div className="absolute inset-0 flex items-center justify-center bg-[#100F0D]/80 text-xs font-mono text-[#E3C184]">
            Mapping macro depth...
          </div>
        )}

        {!compact && ready && (
          <div className="pointer-events-none absolute top-3 left-3 flex items-center gap-2 rounded-md border border-white/15 bg-black/65 px-2.5 py-1 text-[10px] font-mono text-[#EDE7DB] backdrop-blur-xs">
            <Layers className="h-3 w-3 text-[#C29B57]" aria-hidden="true" />
            <span>3D Parallax · {engineLabel}</span>
            {separationPct !== null && (
              <span className="text-[#E3C184]">· {separationPct}% depth contrast</span>
            )}
          </div>
        )}
      </div>

      {!compact && (
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2.5 rounded-xl border border-white/15 bg-[#191714]/92 px-3.5 py-2 text-xs text-[#FAF8F4] backdrop-blur-sm">
          <span className="hidden sm:inline-flex items-center gap-1 text-[11px] text-[#A39B8E]">
            <Move className="h-3 w-3 text-[#C29B57]" aria-hidden="true" />
            Tilt cursor
          </span>

          <label className="inline-flex items-center gap-2 text-[11px] font-mono text-[#E6DFD2]">
            Depth
            <input
              type="range"
              min={0.4}
              max={2.0}
              step={0.1}
              value={intensity}
              aria-label="3D depth intensity"
              onChange={(e) => setIntensity(Number(e.target.value))}
              className="w-24 accent-[#C29B57]"
            />
            <span className="w-7 text-right tabular-nums">{intensity.toFixed(1)}×</span>
          </label>

          <button
            type="button"
            onClick={() => setBreathe((b) => !b)}
            aria-pressed={breathe}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
              breathe
                ? 'border-[#C29B57] bg-[#C29B57]/25 text-[#F4D8A3]'
                : 'border-white/20 text-[#DDD5C7] hover:bg-white/10'
            }`}
          >
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            Auto-Float
          </button>

          <button
            type="button"
            onClick={() => setShowDepth((s) => !s)}
            aria-pressed={showDepth}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
              showDepth
                ? 'border-[#C29B57] bg-[#C29B57] text-[#141311]'
                : 'border-white/20 text-[#DDD5C7] hover:bg-white/10'
            }`}
          >
            <Eye className="h-3 w-3" aria-hidden="true" />
            {showDepth ? 'Photo View' : 'Peek Depth Map'}
          </button>

          {'DeviceOrientationEvent' in window && (
            <button
              type="button"
              onClick={() => void toggleGyro()}
              aria-pressed={gyroEnabled}
              className={`sm:hidden inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                gyroEnabled
                  ? 'border-[#C29B57] bg-[#C29B57]/25 text-[#F4D8A3]'
                  : 'border-white/20 text-[#DDD5C7]'
              }`}
            >
              Tilt Sensor
            </button>
          )}
        </div>
      )}
    </div>
  );

  function build2DFallback(
    target: HTMLCanvasElement,
    sourceImg: HTMLImageElement,
    depthBytes: Uint8ClampedArray,
    dW: number,
    dH: number,
    rW: number,
    rH: number
  ): (ox: number, oy: number) => void {
    const ctx = target.getContext('2d', { willReadFrequently: true });
    if (!ctx) return () => {};

    // Foreground sharp subject masked by depth buffer
    const fgCanvas = document.createElement('canvas');
    fgCanvas.width = rW;
    fgCanvas.height = rH;
    const fgCtx = fgCanvas.getContext('2d');

    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = dW;
    maskCanvas.height = dH;
    const mCtx = maskCanvas.getContext('2d');
    if (mCtx && fgCtx) {
      const mData = mCtx.createImageData(dW, dH);
      for (let i = 0; i < depthBytes.length; i++) {
        const a = Math.max(0, Math.min(255, Math.round((depthBytes[i] - 95) * 2.1)));
        const o = i * 4;
        mData.data[o] = 255;
        mData.data[o + 1] = 255;
        mData.data[o + 2] = 255;
        mData.data[o + 3] = a;
      }
      mCtx.putImageData(mData, 0, 0);
      fgCtx.drawImage(sourceImg, 0, 0, rW, rH);
      fgCtx.globalCompositeOperation = 'destination-in';
      fgCtx.drawImage(maskCanvas, 0, 0, rW, rH);
      fgCtx.globalCompositeOperation = 'source-over';
    }

    const heatCanvas = document.createElement('canvas');
    heatCanvas.width = dW;
    heatCanvas.height = dH;
    const hCtx = heatCanvas.getContext('2d');
    if (hCtx) {
      const hRgba = buildDepthHeatmapRgba(depthBytes);
      const hImg = hCtx.createImageData(dW, dH);
      hImg.data.set(hRgba);
      hCtx.putImageData(hImg, 0, 0);
    }

    return (ox, oy) => {
      if (showDepthRef.current) {
        ctx.drawImage(heatCanvas, 0, 0, rW, rH);
        return;
      }
      const shift = Math.min(rW, rH) * 0.022 * intensityRef.current;
      const pad = shift * 2.2;
      ctx.clearRect(0, 0, rW, rH);
      // Background bokeh shifts slightly opposite
      ctx.drawImage(
        sourceImg,
        -pad + ox * shift * 0.45,
        -pad + oy * shift * 0.45,
        rW + pad * 2,
        rH + pad * 2
      );
      // Foreground subject floats further forward
      ctx.drawImage(
        fgCanvas,
        -pad - ox * shift * 0.95,
        -pad - oy * shift * 0.95,
        rW + pad * 2,
        rH + pad * 2
      );
    };
  }
}
