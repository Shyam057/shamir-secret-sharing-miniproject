// script.js

const PRIME = 257;

let originalImageData = null;
let shareCanvases = [];
let shareXs = [];
let currentK = null;
let currentN = null;

let demoPixelIndex = 0;      // which pixel we use for internal demo
let demoSecretGray = null;   // gray value of that pixel
let demoCoeffs = null;       // polynomial coefficients [a0..a_{k-1}]
let demoShares = null;       // shares for that pixel: [{x,y},...]

const statusEl = document.getElementById("statusMessage");

// ---- Status helper ----
function setStatus(message, type = "info") {
  statusEl.textContent = message;
  statusEl.classList.remove("status-success", "status-error", "status-info");
  if (type === "success") statusEl.classList.add("status-success");
  else if (type === "error") statusEl.classList.add("status-error");
  else statusEl.classList.add("status-info");
}

function toggleShareSelection(wrapper) {
  wrapper.classList.toggle("selected");
}

// Utility: positive modulo
function mod(a, p) {
  return ((a % p) + p) % p;
}

// Simple modular inverse (PRIME small → brute force is OK)
function modInverse(a, p) {
  a = mod(a, p);
  if (a === 0) throw new Error("No inverse for 0");
  for (let x = 1; x < p; x++) {
    if (mod(a * x, p) === 1) return x;
  }
  throw new Error("No inverse found");
}

// Make random polynomial coefficients of degree k-1 with a0 = secret
function makePolynomial(secret, k) {
  const coeffs = [secret];
  for (let i = 1; i < k; i++) {
    coeffs.push(Math.floor(Math.random() * PRIME));
  }
  return coeffs;
}

// Evaluate polynomial at x (mod PRIME)
function evalPolynomial(coeffs, x) {
  let y = 0;
  let power = 1;
  for (const a of coeffs) {
    y = mod(y + a * power, PRIME);
    power = mod(power * x, PRIME);
  }
  return y;
}

// Split a single pixel value into n shares (Shamir (k,n)), optionally reusing coeffs
function shamirSplitPixel(secret, k, n, coeffsOpt = null) {
  const coeffs = coeffsOpt || makePolynomial(secret, k);
  const shares = [];
  for (let x = 1; x <= n; x++) {
    const y = evalPolynomial(coeffs, x);
    shares.push({ x, y: y === 256 ? 255 : y });
  }
  return { coeffs, shares };
}

// Lagrange interpolation at x=0 (used in reconstruction)
function lagrangeAtZero(points) {
  let total = 0;
  const p = PRIME;

  for (let i = 0; i < points.length; i++) {
    const xi = points[i].x;
    const yi = points[i].y;

    let num = 1;
    let den = 1;

    for (let j = 0; j < points.length; j++) {
      if (i === j) continue;
      const xj = points[j].x;
      num = mod(num * (-xj), p);
      den = mod(den * (xi - xj), p);
    }

    const invDen = modInverse(den, p);
    const Li0 = mod(num * invDen, p);
    const contrib = mod(yi * Li0, p);
    total = mod(total + contrib, p);
  }

  return total;
}

// Lagrange interpolation at x=0 WITH step-by-step log (for demo)
function lagrangeStepsAtZero(points) {
  const p = PRIME;
  let total = 0;
  let log = "";

  log += `Using ${points.length} points to reconstruct f(0):\n\n`;

  for (let i = 0; i < points.length; i++) {
    const xi = points[i].x;
    const yi = points[i].y;

    log += `Term ${i + 1} using point (x = ${xi}, y = ${yi}):\n`;

    let num = 1;
    let den = 1;

    for (let j = 0; j < points.length; j++) {
      if (i === j) continue;
      const xj = points[j].x;
      const prevNum = num;
      const prevDen = den;
      num = mod(num * (-xj), p);       // (0 - xj)
      den = mod(den * (xi - xj), p);

      log += `  multiply numerator by (0 − x${j + 1}) = (0 − ${xj}) = ${-xj}  →  ${prevNum} → ${num} (mod ${p})\n`;
      log += `  multiply denominator by (x${i + 1} − x${j + 1}) = (${xi} − ${xj}) = ${xi - xj}  →  ${prevDen} → ${den} (mod ${p})\n`;
    }

    const invDen = modInverse(den, p);
    const Li0 = mod(num * invDen, p);
    const contrib = mod(yi * Li0, p);
    total = mod(total + contrib, p);

    log += `  L${i + 1}(0) = num · den⁻¹ = ${num} · ${invDen} = ${Li0} (mod ${p})\n`;
    log += `  contribution to f(0): y${i + 1} · L${i + 1}(0) = ${yi} · ${Li0} = ${contrib} (mod ${p})\n`;
    log += `  partial sum f(0): ${total} (mod ${p})\n\n`;
  }

  log += `Final f(0) = ${total} (mod ${p})\n`;
  return { value: total, log };
}

// Resize image to max 128 px
function drawResizedImageToCanvas(img, canvas) {
  const maxSize = 128;
  let { width, height } = img;

  if (width > height) {
    if (width > maxSize) {
      height = Math.round((height * maxSize) / width);
      width = maxSize;
    }
  } else {
    if (height > maxSize) {
      width = Math.round((width * maxSize) / height);
      height = maxSize;
    }
  }

  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, width, height);
}

// RGB → grayscale
function rgbToGray(r, g, b) {
  return Math.round(0.299 * r + 0.587 * g + 0.114 * b);
}

// Superscript helper: 2 → ² etc
function toSuperscript(n) {
  const map = { "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", "-": "⁻" };
  const s = String(n);
  return s.split("").map(ch => map[ch] || ch).join("");
}

// Handle image upload
document.getElementById("imageInput").addEventListener("change", function (e) {
  const file = e.target.files[0];
  if (!file) {
    setStatus("No image selected.", "error");
    return;
  }

  const img = new Image();
  img.onload = function () {
    const canvas = document.getElementById("originalCanvas");
    drawResizedImageToCanvas(img, canvas);

    const ctx = canvas.getContext("2d");
    originalImageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    setStatus("Image loaded and resized. Choose k, n and click “Generate Shares”.", "success");
  };
  img.src = URL.createObjectURL(file);
});

// Generate shares
document.getElementById("generateSharesBtn").addEventListener("click", function () {
  if (!originalImageData) {
    setStatus("Please upload an image first.", "error");
    return;
  }

  const k = parseInt(document.getElementById("kInput").value, 10);
  const n = parseInt(document.getElementById("nInput").value, 10);

  if (!Number.isInteger(k) || !Number.isInteger(n) || k < 2 || n < 2 || k > n) {
    setStatus("Please enter valid integers with 2 ≤ k ≤ n.", "error");
    return;
  }

  currentK = k;
  currentN = n;

  const width = originalImageData.width;
  const height = originalImageData.height;
  const totalPixels = width * height;
  const srcData = originalImageData.data;

  const sharesContainer = document.getElementById("sharesContainer");
  sharesContainer.innerHTML = "";
  shareCanvases = [];
  shareXs = [];

  // reset demo data
  demoSecretGray = null;
  demoCoeffs = null;
  demoShares = null;

  const shareImageDatas = [];

  // Create canvases and imageData for each share
  for (let i = 0; i < n; i++) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    const imgData = ctx.createImageData(width, height);
    shareImageDatas.push({ canvas, ctx, imgData });

    shareCanvases.push(canvas);
    shareXs.push(i + 1);

    const wrapper = document.createElement("div");
    wrapper.className = "share-item";
    wrapper.dataset.index = i;
    wrapper.tabIndex = 0;
    wrapper.appendChild(canvas);

    const label = document.createElement("span");
    label.className = "share-label";
    label.textContent = `Share ${i + 1} (x = ${i + 1})`;
    wrapper.appendChild(label);

    wrapper.addEventListener("click", () => toggleShareSelection(wrapper));
    wrapper.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        toggleShareSelection(wrapper);
      }
    });

    sharesContainer.appendChild(wrapper);
  }

  // Fill share image pixels
  for (let idx = 0; idx < totalPixels; idx++) {
    const baseIndex = idx * 4;
    const r = srcData[baseIndex];
    const g = srcData[baseIndex + 1];
    const b = srcData[baseIndex + 2];
    const a = srcData[baseIndex + 3];

    const gray = rgbToGray(r, g, b);

    let result;
    if (idx === demoPixelIndex) {
      // For the demo pixel, store polynomial and shares
      result = shamirSplitPixel(gray, k, n);
      demoSecretGray = gray;
      demoCoeffs = result.coeffs;
      demoShares = result.shares;
    } else {
      result = shamirSplitPixel(gray, k, n);
    }

    const pixelShares = result.shares;

    for (let s = 0; s < n; s++) {
      const y = pixelShares[s].y;
      const imgData = shareImageDatas[s].imgData;
      imgData.data[baseIndex] = y;
      imgData.data[baseIndex + 1] = y;
      imgData.data[baseIndex + 2] = y;
      imgData.data[baseIndex + 3] = a;
    }
  }

  // Draw each share
  for (let s = 0; s < n; s++) {
    const { canvas, ctx, imgData } = shareImageDatas[s];
    ctx.putImageData(imgData, 0, 0);
  }

  // Clear previous reconstruction
  const reconCanvas = document.getElementById("reconstructedCanvas");
  const reconCtx = reconCanvas.getContext("2d");
  reconCtx.clearRect(0, 0, reconCanvas.width, reconCanvas.height);

  setStatus(
    `Generated ${n} share images with threshold k = ${k}. Select any subset and click “Reconstruct”.`,
    "success"
  );
});

// Reconstruct from selected shares
document.getElementById("reconstructBtn").addEventListener("click", function () {
  if (shareCanvases.length === 0) {
    setStatus("Please generate shares first.", "error");
    return;
  }
  if (currentK === null) {
    setStatus("No threshold information. Please generate shares again.", "error");
    return;
  }

  const selectedItems = document.querySelectorAll(".share-item.selected");
  const selectedCount = selectedItems.length;

  const reconCanvas = document.getElementById("reconstructedCanvas");
  const reconCtx = reconCanvas.getContext("2d");

  if (selectedCount < currentK) {
    // Clear any previously reconstructed image
    reconCtx.clearRect(0, 0, reconCanvas.width, reconCanvas.height);
    setStatus(
      `You selected only ${selectedCount} share(s). Need at least k = ${currentK} to reconstruct. Reconstructed image cleared.`,
      "error"
    );
    return;
  }

  // Collect selected indices
  const selectedIndices = [];
  selectedItems.forEach(item => {
    selectedIndices.push(parseInt(item.dataset.index, 10));
  });

  const width = shareCanvases[0].width;
  const height = shareCanvases[0].height;
  const totalPixels = width * height;

  const selectedShareData = [];
  const selectedXs = [];

  for (const idx of selectedIndices) {
    const canvas = shareCanvases[idx];
    const ctx = canvas.getContext("2d");
    const data = ctx.getImageData(0, 0, width, height).data;
    selectedShareData.push(data);
    selectedXs.push(shareXs[idx]);
  }

  reconCanvas.width = width;
  reconCanvas.height = height;
  const reconImgData = reconCtx.createImageData(width, height);

  // Reconstruct each pixel from selected shares
  for (let idx = 0; idx < totalPixels; idx++) {
    const baseIndex = idx * 4;

    const points = [];
    for (let j = 0; j < selectedShareData.length; j++) {
      const data = selectedShareData[j];
      const y = data[baseIndex];
      points.push({ x: selectedXs[j], y });
    }

    let secret = lagrangeAtZero(points);
    if (secret < 0) secret = 0;
    if (secret > 255) secret = 255;

    reconImgData.data[baseIndex] = secret;
    reconImgData.data[baseIndex + 1] = secret;
    reconImgData.data[baseIndex + 2] = secret;
    reconImgData.data[baseIndex + 3] = 255;
  }

  reconCtx.putImageData(reconImgData, 0, 0);
  setStatus(
    `Reconstructed image from ${selectedCount} selected share(s). Threshold k = ${currentK}.`,
    "success"
  );
});
