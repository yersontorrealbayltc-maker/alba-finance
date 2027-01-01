import React, { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';

export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export const OfflineBanner: React.FC = () => {
  const online = useOnlineStatus();
  if (online) return null;
  return (
    <div
      role="alert"
      className="sticky top-0 z-[65] flex items-center justify-center gap-2 border-b border-rose-500/40 bg-rose-950/95 px-4 py-2 text-xs font-bold text-rose-100 backdrop-blur"
    >
      <WifiOff className="h-4 w-4 text-rose-400" />
      <span>Sin conexión a internet. Puedes consultar, pero no se permite registrar ni confirmar dinero sin conexión.</span>
    </div>
  );
};
