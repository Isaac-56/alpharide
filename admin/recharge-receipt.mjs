const LOGO = '/assets/receipt-logo.png';
const PAID_STAMP = '/assets/alpha-nexus-paid.webp';
const W = 1240, H = 1754, M = 100;
const INK = '#17251b', GREEN = '#237332', MUTED = '#56645a';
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

export async function renderRechargeReceipt(record) {
  const model = rechargeReceiptModel(record);
  const [logo, stamp] = await Promise.all([loadImage(LOGO), loadImage(PAID_STAMP)]);
  const pages = [];
  let canvas, ctx, y;
  const write = (s, x, baseline, size, color = INK, bold = false, align = 'left') => {
    ctx.font = `${bold ? 'bold ' : ''}${size}px Arial, sans-serif`;
    ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(String(s), x, baseline);
  };
  const rule = (at, color = '#dce5dc', thickness = 2) => {
    ctx.strokeStyle = color; ctx.lineWidth = thickness; ctx.beginPath();
    ctx.moveTo(M, at); ctx.lineTo(W - M, at); ctx.stroke();
  };
  function page() {
    canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H;
    ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    const logoScale = Math.min(190 / logo.naturalWidth, 150 / logo.naturalHeight);
    const lw = logo.naturalWidth * logoScale, lh = logo.naturalHeight * logoScale;
    ctx.drawImage(logo, (W - lw) / 2, 54 + (150 - lh) / 2, lw, lh);
    write('ALPHA NEXUS LTD', W / 2, 238, 35, INK, true, 'center');
    write('JUBA, SOUTH SUDAN', W / 2, 273, 22, MUTED, false, 'center');
    rule(302, GREEN, 4);
    write(pages.length ? 'WALLET RECHARGE RECEIPT — CONTINUED' : 'WALLET RECHARGE RECEIPT', W / 2, 365, pages.length ? 32 : 41, INK, true, 'center');
    write('ALPHA PLUS · DRIVER WALLET', W / 2, 409, 23, GREEN, true, 'center');
    rule(446);
    rule(1614);
    write('Alpha Nexus Ltd  |  Juba, South Sudan', W / 2, 1661, 23, INK, true, 'center');
    write('Electronically issued by AlphaRide · Keep this receipt for your records.', W / 2, 1698, 21, MUTED, false, 'center');
    y = 478; pages.push(canvas);
  }
  function wrap(s, width) {
    ctx.font = '29px Arial, sans-serif';
    const lines = [];
    for (const paragraph of String(s).split('\n')) {
      let line = '';
      for (const word of paragraph.split(/\s+/)) {
        const next = line ? line + ' ' + word : word;
        if (ctx.measureText(next).width <= width) { line = next; continue; }
        if (line) { lines.push(line); line = ''; }
        for (const char of word) {
          if (ctx.measureText(line + char).width > width && line) { lines.push(line); line = ''; }
          line += char;
        }
      }
      lines.push(line);
    }
    return lines;
  }
  page();
  for (const [label, value] of model.fields) {
    const lines = wrap(value, W - M - 465);
    let first = true;
    for (const line of lines) {
      if (y + 72 > 1550) { page(); first = true; }
      if (first) write(label.toUpperCase(), M, y + 30, 23, GREEN, true);
      write(line, 465, y + 30, 29, INK, label === 'Balance after');
      y += 39; first = false;
    }
    y += 23; rule(y - 5);
  }
  // The paid stamp belongs below the amount on the last page, never on a pending proof.
  if (y + 405 > 1560) page();
  y += 28;
  ctx.fillStyle = '#edfae9'; roundedPath(ctx, M, y, W - 2 * M, 142, 18); ctx.fill();
  write('AMOUNT RECHARGED', W / 2, y + 43, 25, GREEN, true, 'center');
  write(model.total, W / 2, y + 105, 54, INK, true, 'center');
  const stampW = 410, stampH = stampW * 476 / 1244;
  const sx = (W - stampW) / 2, sy = y + 179;
  // Position the supplied stamp artwork on the white page, excluding its black outer margin.
  ctx.save(); roundedPath(ctx, sx, sy, stampW, stampH, 22); ctx.clip();
  ctx.drawImage(stamp, 18, 82, 1244, 476, sx, sy, stampW, stampH);
  ctx.restore();
  write('Payment recorded · Wallet credited', W / 2, sy + stampH + 34, 21, MUTED, false, 'center');
  return { model, pages };
}

export async function buildRechargeReceiptPdf(record, { Pdf = globalThis.jspdf?.jsPDF } = {}) {
  if (!Pdf) throw new Error('PDF support is still loading. Please retry.');
  const { model, pages } = await renderRechargeReceipt(record);
  const pdf = new Pdf({ unit: 'mm', format: 'a4', compress: true });
  pages.forEach((sheet, index) => {
    if (index) pdf.addPage();
    pdf.addImage(sheet.toDataURL('image/png'), 'PNG', 0, 0, 210, 297);
  });
  pdf.setProperties({ title: `Alpha wallet recharge receipt ${model.number}`, author: 'Alpha Nexus Ltd' });
  return pdf;
}

export async function downloadRechargeReceipt(record) {
  const model = rechargeReceiptModel(record);
  const pdf = await buildRechargeReceiptPdf(record);
  pdf.save(`AlphaRide-Recharge-${token(model.number) || 'Receipt'}.pdf`);
}
