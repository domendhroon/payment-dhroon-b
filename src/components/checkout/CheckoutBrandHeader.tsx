import React from 'react';
import { Landmark } from 'lucide-react';
import { ProviderTheme } from './checkoutTypes';

export function LowPolyBackground({ bg, poly }: { bg: string; poly: [string, string, string, string] }) {
  return (
    <svg
      viewBox="0 0 380 180"
      preserveAspectRatio="none"
      className="absolute inset-0 w-full h-full pointer-events-none"
      aria-hidden="true"
    >
      <rect width="380" height="180" fill={bg} />
      <polygon points="0,0 95,0 45,65" fill={poly[1]} />
      <polygon points="95,0 190,0 135,55" fill={bg} />
      <polygon points="190,0 285,0 245,70" fill={poly[1]} />
      <polygon points="285,0 380,0 340,60" fill={poly[0]} />
      <polygon points="0,0 45,65 0,120" fill={bg} />
      <polygon points="95,0 135,55 45,65" fill={poly[0]} />
      <polygon points="190,0 245,70 135,55" fill={poly[1]} />
      <polygon points="285,0 340,60 245,70" fill={bg} />
      <polygon points="380,0 380,95 340,60" fill={poly[1]} />
      <polygon points="45,65 135,55 90,130" fill={poly[2]} />
      <polygon points="135,55 245,70 195,125" fill={poly[0]} />
      <polygon points="245,70 340,60 295,135" fill={poly[1]} />
      <polygon points="0,120 45,65 90,130" fill={poly[0]} />
      <polygon points="135,55 195,125 90,130" fill={bg} />
      <polygon points="245,70 295,135 195,125" fill={poly[2]} />
      <polygon points="340,60 380,95 295,135" fill={bg} />
      <polygon points="0,120 90,130 50,180 0,180" fill={poly[3]} />
      <polygon points="90,130 195,125 140,180 50,180" fill={poly[1]} />
      <polygon points="195,125 295,135 245,180 140,180" fill={poly[0]} />
      <polygon points="295,135 380,95 380,180 245,180" fill={poly[3]} />
    </svg>
  );
}

export function ProviderBrandHeader({
  selectedMethod,
  currentTheme,
}: {
  selectedMethod: string;
  currentTheme: ProviderTheme;
}) {
  if (selectedMethod === 'BKASH') {
    return (
      <img
        src="/assets/providers/bkash-wide.png"
        alt="bKash Payment"
        className="w-64 sm:w-72 h-auto object-contain"
        referrerPolicy="no-referrer"
      />
    );
  }
  if (selectedMethod === 'NAGAD') {
    return (
      <div className="w-64 sm:w-72 border border-[#C81D22] rounded-md px-4 py-1.5 flex items-center justify-between gap-2">
        <span className="text-[20px] font-semibold text-[#333333]">
          <span className="text-[#C81D22]">N</span>agad
        </span>
        <img
          src="/assets/providers/nagad.png"
          alt="Nagad"
          className="w-9 h-9 object-contain"
          referrerPolicy="no-referrer"
        />
        <span className="text-[20px] font-medium text-[#C81D22]">Payment</span>
      </div>
    );
  }
  if (selectedMethod === 'ROCKET') {
    return (
      <div className="w-64 sm:w-72 border border-[#8C3494] rounded-md px-4 py-1.5 flex items-center justify-between gap-2">
        <span className="text-[20px] font-semibold text-[#8C3494]">Rocket</span>
        <img
          src="/assets/providers/rocket.png"
          alt="Rocket"
          className="w-9 h-9 object-contain"
          referrerPolicy="no-referrer"
        />
        <span className="text-[20px] font-medium text-[#8C3494]">Payment</span>
      </div>
    );
  }
  if (selectedMethod === 'UPAY') {
    return (
      <div className="w-64 sm:w-72 border border-[#1D4B9A] rounded-md px-4 py-1.5 flex items-center justify-between gap-2">
        <span className="text-[20px] font-semibold text-[#1D4B9A]">Upay</span>
        <img
          src="/assets/providers/upay.png"
          alt="Upay"
          className="w-9 h-9 object-contain"
          referrerPolicy="no-referrer"
        />
        <span className="text-[20px] font-medium text-[#1D4B9A]">Payment</span>
      </div>
    );
  }
  return (
    <div
      className="w-64 sm:w-72 border rounded-md px-4 py-2 flex items-center justify-center gap-2"
      style={{ borderColor: currentTheme.ink }}
    >
      <Landmark className="w-5 h-5" style={{ color: currentTheme.ink }} />
      <span className="text-[18px] font-semibold" style={{ color: currentTheme.ink }}>
        {currentTheme.name}
      </span>
    </div>
  );
}
