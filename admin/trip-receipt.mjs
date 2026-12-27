const LOGO = '/assets/receipt-logo.png';
const amount = (value, currency) => `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value)} ${currency}`;

export function receiptModel(record) {
  if (!record || (record.status && record.status !== 'completed') ||
      typeof record.finalFare !== 'number' || !Number.isFinite(record.finalFare) || record.finalFare < 0 ||
      !record.receiptNumber) {
    throw new Error('A recorded final receipt is not available for this ride yet.');
  }
  const currency = record.currencyCode || 'SSP';
  const fields = [['Receipt number', String(record.receiptNumber)]];
  if (Number.isFinite(record.completedAtMillis) && record.completedAtMillis > 0) {
    const date = new Date(record.completedAtMillis + 7200000);
    fields.push(['Completed (Juba, UTC+02)', date.toISOString().slice(0, 16).replace('T', ' ')]);
  }
  fields.push(['Pickup', record.pickupAddress || 'Not recorded'],
    ['Destination', record.destinationAddress || 'Not recorded'],
    ['Payment method', record.paymentMethod === 'cash' ? 'Cash' : record.paymentMethod || 'Not recorded']);
  const distance = record.actualDistanceMeters;
  if (Number.isFinite(distance) && distance >= 0) fields.push(["Distance travelled", `${(distance / 1000).toFixed(2)} km`]);
  const waiting = record.waitingCharge;
  if (Number.isFinite(waiting) && waiting > 0 && waiting <= record.finalFare) {
    fields.push(['Ride fare', amount(record.finalFare - waiting, currency)], ['Waiting charge', amount(waiting, currency)]);
  }
  // This allowlist deliberately excludes driver earnings, commission and contact details.
  return { number: String(record.receiptNumber), fields, total: amount(record.finalFare, currency) };
}

function browserCanvas() {
  const canvas = document.createElement('canvas');
  canvas.width = 900; canvas.height = 1200;
  return canvas;
}
function browserLogo() {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const timeout = setTimeout(() => reject(new Error('Receipt logo could not load. Please retry.')), 10000);
    image.onload = () => { clearTimeout(timeout); resolve(image); };
    image.onerror = () => { clearTimeout(timeout); reject(new Error('Receipt logo could not load. Please retry.')); };
    image.src = LOGO;
  });
}

export async function buildTripReceiptPdf(record, {
  createCanvas = browserCanvas, loadLogo = browserLogo, Pdf = globalThis.jspdf?.jsPDF,
} = {}) {
  const model = receiptModel(record);
  if (!Pdf) throw new Error('PDF support is still loading. Please retry.');
  const logo = await loadLogo();
  const pages = [];
  let canvas, ctx, y;
  function page() {
    canvas = createCanvas(); canvas.width = 900; canvas.height = 1200;
    ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 900, 1200);
    ctx.drawImage(logo, 400, 24, 100, 100);
    ctx.fillStyle = '#17251b'; ctx.textAlign = 'center';
    ctx.font = 'bold 25px Arial, sans-serif'; ctx.fillText('ALPHA RIDE', 450, 156);
    ctx.font = 'bold 33px Arial, sans-serif'; ctx.fillText(pages.length ? 'TRIP RECEIPT · CONTINUED' : 'TRIP RECEIPT', 450, 204);
    ctx.font = '22px Arial, sans-serif'; ctx.fillText('Thank you for riding with Alpha.', 450, 244);
    ctx.strokeStyle = '#dce5dc'; ctx.beginPath(); ctx.moveTo(64, 272); ctx.lineTo(836, 272); ctx.stroke();
    ctx.textAlign = 'center'; y = 310; pages.push(canvas);
  }
  page();
  function line(text, { bold = false, size = 26, color = '#17251b' } = {}) {
    if (y > 1060) page();
    ctx.font = `${bold ? 'bold ' : ''}${size}px Arial, sans-serif`; ctx.fillStyle = color;
    ctx.fillText(text, 450, y); y += 30;
  }
  function wrapped(text) {
    let current = '';
    // Character wrapping handles long references and scripts without spaces too.
    ctx.font = '26px Arial, sans-serif';
    for (const char of String(text)) {
      if (char === '\n' || ctx.measureText(current + char).width > 772) {
        line(current); current = char === '\n' ? '' : char;
      } else current += char;
    }
    if (current) line(current);
  }
  for (const [label, value] of model.fields) {
    if (y > 990) page();
    line(label.toUpperCase(), { bold: true, size: 19, color: '#237332' });
    wrapped(value); y += 10;
  }
  if (y > 930) page();
  const totalTop = y + 4;
  ctx.fillStyle = '#edfae9'; ctx.fillRect(130, totalTop, 640, 92);
  y = totalTop + 26;
  line('FINAL FARE', { bold: true, size: 19 });
  y = totalTop + 64;
  line(model.total, { bold: true, size: 39 });
  y = totalTop + 132;
  line('Completed trip. Keep this receipt for your records.', { size: 20, color: '#56645a' });
  const pdf = new Pdf({ unit: 'mm', format: 'a4', compress: true });
  pages.forEach((sheet, index) => {
    if (index) pdf.addPage();
    pdf.addImage(sheet.toDataURL('image/jpeg', 0.95), 'JPEG', 10, 12, 190, 253.33);
  });
  pdf.setProperties({ title: `Alpha trip receipt ${model.number}`, author: 'AlphaRide' });
  return pdf;
}

export async function downloadTripReceipt(record) {
  const pdf = await buildTripReceiptPdf(record);
  const name = String(record.receiptNumber).replace(/[^a-z0-9_-]/gi, '-');
  pdf.save(`AlphaRide-Trip-${name}.pdf`);
}

export function showTripReceipt(record) {
  const model = receiptModel(record);
  const dialog = document.createElement('dialog');
  dialog.className = 'trip-receipt-dialog';
  dialog.setAttribute('aria-label', 'Trip receipt');
  const paper = document.createElement('article'); paper.className = 'trip-receipt-paper';
  const logo = document.createElement('img'); logo.src = LOGO; logo.alt = 'AlphaRide';
  const brand = document.createElement('strong'); brand.textContent = 'ALPHA RIDE';
  const heading = document.createElement('h2'); heading.textContent = 'TRIP RECEIPT';
  const thanks = document.createElement('p'); thanks.textContent = 'Thank you for riding with Alpha.';
  paper.append(logo, brand, heading, thanks);
  const details = document.createElement('dl');
  for (const [label, value] of model.fields) {
    const term = document.createElement('dt'); term.textContent = label;
    const description = document.createElement('dd'); description.textContent = value;
    details.append(term, description);
  }
  const total = document.createElement('div'); total.className = 'trip-receipt-total';
  const label = document.createElement('span'); label.textContent = 'FINAL FARE';
  const value = document.createElement('strong'); value.textContent = model.total;
  total.append(label, value);
  const footer = document.createElement('p'); footer.textContent = 'Completed trip. Keep this receipt for your records.';
  paper.append(details, total, footer);
  const error = document.createElement('p'); error.setAttribute('role', 'status');
  const actions = document.createElement('div'); actions.className = 'trip-receipt-actions';
  const close = document.createElement('button'); close.type = 'button'; close.className = 'secondary'; close.textContent = 'Close';
  close.addEventListener('click', () => dialog.close());
  const download = document.createElement('button'); download.type = 'button'; download.className = 'primary'; download.textContent = 'Download PDF';
  download.addEventListener('click', async () => {
    download.disabled = true; download.textContent = 'Preparing PDF…'; error.textContent = '';
    try { await downloadTripReceipt(record); }
    catch (problem) { error.textContent = problem.message || 'Could not create the PDF. Please retry.'; }
    finally { download.disabled = false; download.textContent = 'Download PDF'; }
  });
  actions.append(close, download); dialog.append(paper, error, actions);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog); dialog.showModal(); close.focus();
}

