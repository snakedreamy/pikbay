/** procedural Alpine tram poster rendered at 4×, downsampled to 200×120, and encoded as a real q=0.76 JPEG sample. */
export function sampleImage(): Promise<Blob> {
  const poster = document.createElement('canvas');
  poster.width = 800;
  poster.height = 480;
  const ctx = poster.getContext('2d')!;
  ctx.scale(4, 4);
  const ink = '#102e38', paper = '#ffefd1', red = '#ed4f24';
  function shape(fill: string, ...points: number[]) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    for (let i = 0; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
    ctx.closePath();
    ctx.fill();
  }
  const sky = ctx.createLinearGradient(0, 0, 0, 88);
  sky.addColorStop(0, '#f9ac69');
  sky.addColorStop(1, '#ffe4b0');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 200, 120);
  ctx.fillStyle = paper;
  ctx.beginPath();
  ctx.arc(145, 38, 28, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = ink;
  ctx.font = '900 21px sans-serif';
  ctx.fillText('ALPINE', 10, 26);
  ctx.font = 'bold 6px monospace';
  ctx.fillText('46°31′ N   08°03′ E', 11, 36);
  shape('#78a8a2', 0, 63, 28, 47, 57, 69, 108, 17, 145, 64, 179, 29, 200, 51, 200, 120, 0, 120);
  shape(paper, 51, 75, 108, 17, 132, 48, 112, 36, 112, 41, 100, 35, 94, 48, 92, 44, 75, 62, 78, 51);
  shape('#386975', 14, 90, 78, 51, 67, 68, 87, 56, 79, 73, 114, 45, 102, 61, 125, 52, 153, 81, 189, 49, 200, 64, 200, 120, 0, 120);
  shape('#194955', 0, 59, 55, 82, 94, 95, 154, 86, 200, 66, 200, 120, 0, 120);
  for (let i = 0; i < 76; i++) {
    const x = i * 2.8, y = 90 + 14 * Math.sin(x / 44) + 3 * Math.sin(x / 9);
    const h = 5 + 13 * Math.sin(i * 41) ** 2;
    shape(ink, x - h / 4, y, x, y - h, x + h / 4, y);
    ctx.fillRect(x - 2, y - 1, 4, 44);
  }
  ctx.strokeStyle = ink;
  for (const offset of [0, 3]) {
    ctx.lineWidth = offset ? 0.7 : 1.4;
    ctx.beginPath();
    ctx.moveTo(58, -2 + offset);
    ctx.lineTo(204, 50 + offset);
    ctx.stroke();
  }
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(147, 30);
  ctx.lineTo(141, 42);
  ctx.lineTo(141, 49);
  ctx.stroke();
  ctx.fillStyle = ink;
  ctx.fillRect(140, 28, 13, 5);
  ctx.beginPath();
  ctx.roundRect(118, 47, 46, 33, 8);
  ctx.fillStyle = red;
  ctx.fill();
  ctx.stroke();
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = ink;
    ctx.fillRect(121 + i * 10.5, 51, 8.5, 14);
    shape('#70b1b3', 122 + i * 10.5, 52, 128 + i * 10.5, 52, 122 + i * 10.5, 60);
  }
  ctx.fillStyle = paper;
  ctx.fillRect(119, 67, 44, 1.5);
  ctx.font = 'bold 7px monospace';
  ctx.fillText('08', 150, 76);
  shape(paper, 123, 76, 128, 70, 133, 76);
  const small = document.createElement('canvas');
  small.width = 200;
  small.height = 120;
  const down = small.getContext('2d')!;
  down.imageSmoothingQuality = 'high';
  down.drawImage(poster, 0, 0, small.width, small.height);
  return new Promise((resolve, reject) => small.toBlob((blob) => blob ? resolve(blob) : reject(), 'image/jpeg', 0.76));
}
