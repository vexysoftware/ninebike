import { useEffect, useRef, useState } from 'react';
import { Dialog, Icon } from './ui';

export function PhotoCrop({ file, size, onClose, onSave }: {
  file: File; size: number; onClose: () => void; onSave: (photo: Blob) => Promise<boolean>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [image, setImage] = useState<HTMLImageElement>();
  const [zoom, setZoom] = useState(1);
  const [x, setX] = useState(50);
  const [y, setY] = useState(50);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    let live = true;
    img.src = url;
    void img.decode().then(() => { if (live) setImage(img); }, () => { if (live) setError('Não foi possível abrir esta imagem.'); });
    return () => { live = false; URL.revokeObjectURL(url); };
  }, [file]);

  useEffect(() => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx || !image) return;
    const square = Math.min(image.naturalWidth, image.naturalHeight) / zoom;
    ctx.clearRect(0, 0, size, size);
    ctx.drawImage(image, (image.naturalWidth - square) * x / 100, (image.naturalHeight - square) * y / 100, square, square, 0, 0, size, size);
  }, [image, size, x, y, zoom]);

  async function save() {
    if (!image || !canvas.current || busy) return;
    const target = canvas.current;
    setBusy(true);
    setError('');
    try {
      const photo = await new Promise<Blob | null>((resolve) => target.toBlob(resolve, 'image/webp', .84));
      if (!photo || photo.type !== 'image/webp') { setError('Este navegador não conseguiu converter a foto em WebP.'); return; }
      if (await onSave(photo)) onClose();
      else setError('A foto ainda não foi salva. Tente novamente.');
    } catch { setError('A foto ainda não foi salva. Tente novamente.'); }
    finally { setBusy(false); }
  }

  return <Dialog open title="Ajustar foto" onClose={busy ? () => {} : onClose} footer={<>
    <button className="btn" disabled={busy} onClick={onClose}>Cancelar</button>
    <button className="btn btn-primary" disabled={!image || busy} onClick={() => void save()}><Icon name="check" />{busy ? 'Salvando…' : 'Usar foto'}</button>
  </>}>
    <div className="photo-crop">
      <canvas ref={canvas} width={size} height={size} aria-label="Prévia do recorte quadrado" />
      <div className="photo-crop-controls">
        <label>Zoom <input type="range" min={1} max={3} step={.05} value={zoom} onChange={(e) => setZoom(+e.target.value)} /></label>
        <label>Horizontal <input type="range" min={0} max={100} value={x} onChange={(e) => setX(+e.target.value)} /></label>
        <label>Vertical <input type="range" min={0} max={100} value={y} onChange={(e) => setY(+e.target.value)} /></label>
      </div>
    </div>
    {error && <p role="alert" className="alert alert-danger">{error}</p>}
  </Dialog>;
}
