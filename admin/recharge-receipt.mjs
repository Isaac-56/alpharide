const LOGO = '/assets/receipt-logo.png';
const PAID_STAMP = '/assets/alpha-nexus-paid.webp';
// 203 dpi (8 dots/mm), with a safe printable area of 72 mm or 48 mm.
const DOTS_PER_MM = 8;
const INK = '#111111';
export function rechargePaper(widthMm = 80) {
  if (widthMm !== 80 && widthMm !== 58) throw new Error('Select an 80 mm or 58 mm receipt roll.');
  return { widthMm, width: widthMm * DOTS_PER_MM, margin: (widthMm === 80 ? 4 : 5) * DOTS_PER_MM };
}
const currency = value => `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value)} SSP`;
const token = value => String(value || '').replace(/[^a-z0-9_-]/gi, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
const recordedText = (value, fallback = 'Not recorded') => String(value ?? '').trim() || fallback;

export function rechargeReceiptModel(record) {
  if (!record || (record.status && !['approved', 'completed', 'credited'].includes(record.status)) ||
      !Number.isFinite(record.amount) || record.amount <= 0 ||
      !Number.isFinite(record.balanceBefore) || !Number.isFinite(record.balanceAfter)) {
    throw new Error('A completed wallet recharge is required to issue a paid receipt.');
  }
  const id = token(record.rechargeId || record.transactionId);
  const number = recordedText(record.receiptNumber || record.reference, id ? `ALP-${token(record.plateNumber) || 'DRIVER'}-${id}` : '');
  if (!number) throw new Error('The recorded recharge has no receipt reference.');
  const date = Number.isFinite(record.createdAtMillis) && record.createdAtMillis > 0
    ? new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Juba', dateStyle: 'medium', timeStyle: 'short' }).format(new Date(record.createdAtMillis)) + ' (Juba)'
    : 'Not recorded';
  return {
    number,
    total: currency(record.amount),
    fields: [
      ['Receipt number', number], ['Date & time', date],
      ['Driver', recordedText(record.driverName || record.driverId)],
      ['Phone', recordedText(record.phoneNumber)], ['Vehicle plate', recordedText(record.plateNumber)],
      ['Balance before', currency(record.balanceBefore)], ['Balance after', currency(record.balanceAfter)],
      ['Administrator', recordedText(record.administratorEmail, 'Authorized admin')],
      ['Note', recordedText(record.note, '—')],
    ],
  };
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const fail = () => reject(new Error('Receipt branding could not load. Please retry.'));
    const timer = setTimeout(fail, 10000);
    image.onload = () => { clearTimeout(timer); resolve(image); };
    image.onerror = () => { clearTimeout(timer); fail(); };
    image.src = src;
  });
}

function roundedPath(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

export async function renderRechargeReceipt(record, { widthMm = 80 } = {}) {
  const model = rechargeReceiptModel(record);
  const { width: W, margin: M } = rechargePaper(widthMm);
  const usable = W - 2 * M;
  const [logo, stamp] = await Promise.all([loadImage(LOGO), loadImage(PAID_STAMP)]);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = 1;
  let ctx = canvas.getContext('2d');
  const ops = [];
  let y = 20;
  const font = (size, bold) => `${bold ? 'bold ' : ''}${size}px Arial, sans-serif`;
  const measure = (text, size, bold = false) => {
    ctx.font = font(size, bold);
    return ctx.measureText(String(text)).width;
  };
  // Measure all content before sizing the actual roll, so there is no A4 whitespace.
  function wrap(text, size, bold = false, width = usable) {
    const lines = [];
    for (const paragraph of String(text).split('\n')) {
      let line = '';
      for (const word of paragraph.split(/\s+/)) {
        const next = line ? line + ' ' + word : word;
        if (measure(next, size, bold) <= width) { line = next; continue; }
        if (line) { lines.push(line); line = ''; }
        for (const char of word) {
          if (line && measure(line + char, size, bold) > width) { lines.push(line); line = ''; }
          line += char;
        }
      }
      lines.push(line);
    }
    return lines;
  }
  function write(text, x, baseline, size, bold = false, align = 'left') {
    ops.push(() => {
      ctx.font = font(size, bold); ctx.fillStyle = INK; ctx.textAlign = align;
      ctx.fillText(String(text), x, baseline);
    });
  }
  function centered(text, size, bold = false, gap = 4) {
    for (const line of wrap(text, size, bold)) {
      y += Math.ceil(size * 1.22);
      write(line, W / 2, y, size, bold, 'center');
    }
    y += gap;
  }
  function rule() {
    const at = y + 8;
    ops.push(() => {
      ctx.strokeStyle = INK; ctx.lineWidth = 2; ctx.setLineDash([7, 5]);
      ctx.beginPath(); ctx.moveTo(M, at); ctx.lineTo(W - M, at); ctx.stroke();
      ctx.setLineDash([]);
    });
    y += 20;
  }
  const logoTop = y;
  const logoScale = Math.min(138 / logo.naturalWidth, 104 / logo.naturalHeight);
  const lw = logo.naturalWidth * logoScale, lh = logo.naturalHeight * logoScale;
  ops.push(() => ctx.drawImage(logo, (W - lw) / 2, logoTop, lw, lh));
  y += lh + 4;
  centered('ALPHA NEXUS LTD', 28, true);
  centered('JUBA, SOUTH SUDAN', 21);
  rule();
  centered('WALLET RECHARGE', 28, true, 0);
  centered('RECEIPT', 25, true);
  centered('ALPHA PLUS · DRIVER WALLET', 20);
  rule();
  for (const [label, value] of model.fields) {
    const bold = label === 'Balance after';
    const labelWidth = measure(label, 22, true);
    if (!value.includes('\n') && labelWidth + 20 + measure(value, 23, bold) <= usable) {
      y += 27;
      write(label, M, y, 22, true);
      write(value, W - M, y, 23, bold, 'right');
    } else {
      y += 27;
      write(label, M, y, 22, true);
      for (const line of wrap(value, 23, bold)) {
        y += 28;
        write(line, M, y, 23, bold);
      }
    }
    y += 10;
  }
  rule();
  centered('AMOUNT RECHARGED', 23, true, 0);
  centered(model.total, 38, true, 12);
  rule();
  // Use the company stamp below the total; thermal printers render its colors in monochrome.
  const stampW = Math.min(usable - 12, 390), stampH = stampW * 476 / 1244;
  const sx = (W - stampW) / 2, sy = y + 8;
  ops.push(() => {
    ctx.save(); roundedPath(ctx, sx, sy, stampW, stampH, Math.min(22, stampW / 18)); ctx.clip();
    ctx.drawImage(stamp, 18, 82, 1244, 476, sx, sy, stampW, stampH); ctx.restore();
  });
  y += stampH + 14;
  centered('Payment recorded · Wallet credited', 20);
  rule();
  centered('Thank you for choosing Alpha.', 21, true);
  centered('Keep this receipt for your records.', 20);
  const height = Math.ceil(y + 24);
  canvas.height = height;
  ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, height);
  for (const draw of ops) draw();
  return { model, pages: [canvas], widthMm, heightMm: height / DOTS_PER_MM };
}

export async function buildRechargeReceiptPdf(record, { Pdf = globalThis.jspdf?.jsPDF, widthMm = 80 } = {}) {
  if (!Pdf) throw new Error('PDF support is still loading. Please retry.');
  const { model, pages, heightMm } = await renderRechargeReceipt(record, { widthMm });
  const pdf = new Pdf({ unit: 'mm', format: [widthMm, heightMm], orientation: 'portrait', compress: true });
  pdf.addImage(pages[0].toDataURL('image/png'), 'PNG', 0, 0, widthMm, heightMm);
  pdf.setProperties({ title: `Alpha wallet recharge receipt ${model.number}`, author: 'Alpha Nexus Ltd' });
  return pdf;
}

export async function downloadRechargeReceipt(record, { widthMm = 80 } = {}) {
  const model = rechargeReceiptModel(record);
  const pdf = await buildRechargeReceiptPdf(record, { widthMm });
  pdf.save(`AlphaRide-Recharge-${token(model.number) || 'Receipt'}-${widthMm}mm.pdf`);
}
