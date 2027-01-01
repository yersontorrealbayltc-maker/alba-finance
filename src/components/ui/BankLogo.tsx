import React, { useState } from 'react';
import { VE_BANKS } from '../../../shared/albaCredit/bankCatalog';

/** Muestra public/bancos/<codigo>.png (o binance.png); si falta, un distintivo. */
export const BankLogo: React.FC<{ code?: string; binance?: boolean }> = ({ code, binance }) => {
  const key = binance ? 'binance' : code || 'otro';
  const [failed, setFailed] = useState('');
  const name = binance ? 'Binance' : VE_BANKS[key] || 'Banco';
  const hue = (Number(code || 0) * 47) % 360;
  return failed === key ? (
    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-xs font-extrabold text-white"
      style={{ background: binance ? '#b45309' : `hsl(${hue} 55% 35%)` }}>
      {name.replace(/^(Banco( de| del)?|BBVA) /, '').slice(0, 3).toUpperCase()}
    </span>
  ) : (
    <img src={`/bancos/${key}.png`} alt={name} onError={() => setFailed(key)} className="h-11 w-11 shrink-0 rounded-xl bg-white object-contain p-1" />
  );
};
