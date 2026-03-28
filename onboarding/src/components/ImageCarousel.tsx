import { useState, useEffect } from 'react';

const BASE = import.meta.env.BASE_URL;

const IMAGES = [
  `${BASE}images/Gemini_Generated_Image_xsljolxsljolxslj.png`,
  `${BASE}images/Gemini_Generated_Image_ixo1j2ixo1j2ixo1.png`,
  `${BASE}images/Gemini_Generated_Image_wkm2ogwkm2ogwkm2.png`,
  `${BASE}images/Gemini_Generated_Image_y2xoc7y2xoc7y2xo (1).png`,
  `${BASE}images/Gemini_Generated_Image_tai6d3tai6d3tai6.png`,
];

const INTERVAL = 4000;

export default function ImageCarousel() {
  const [current, setCurrent] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrent((prev) => (prev + 1) % IMAGES.length);
    }, INTERVAL);
    return () => clearInterval(timer);
  }, []);

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        overflow: 'hidden',
        borderRadius: 16,
        background: 'var(--surface)',
      }}
    >
      {IMAGES.map((src, i) => (
        <img
          key={src}
          src={src}
          alt=""
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            opacity: i === current ? 1 : 0,
            transition: 'opacity 1s ease-in-out',
          }}
        />
      ))}
    </div>
  );
}
