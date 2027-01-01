import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { collection, doc, onSnapshot, query, updateDoc, where } from 'firebase/firestore';
import { Bell, CheckCheck, ExternalLink, X } from 'lucide-react';
import { db } from '../firebase';
import { useAuth } from '../context/AuthContext';
import { formatShortDate } from '../utils/financeEngine';

interface NotificationDoc {
  id: string;
  recipientUid: string;
  title: string;
  body: string;
  category: string;
  read: boolean;
  createdAt: string;
}

export const NotificationBell: React.FC = () => {
  const { firebaseUser, loading, effectiveRole } = useAuth();
  const navigate = useNavigate();
  const [items, setItems] = useState<NotificationDoc[]>([]);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<'todas' | 'sin_leer'>('todas');
  const [ringing, setRinging] = useState(false);
  const prevUnread = useRef(0);
  const uid = firebaseUser?.uid || null;

  useEffect(() => {
    if (loading || !uid) {
      setItems([]);
      prevUnread.current = 0;
      return;
    }
    const q = query(collection(db, 'notifications'), where('recipientUid', '==', uid));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<NotificationDoc, 'id'>),
        }));
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setItems(list);
        const unread = list.filter((i) => !i.read).length;
        if (unread > prevUnread.current) {
          setRinging(true);
          setTimeout(() => setRinging(false), 500);
        }
        prevUnread.current = unread;
      },
      () => {}
    );
    return () => {
      unsub();
      setItems([]);
      prevUnread.current = 0;
    };
  }, [uid, loading]);

  if (!firebaseUser) return null;

  const unreadCount = items.filter((i) => !i.read).length;
  const visible = filter === 'sin_leer' ? items.filter((i) => !i.read) : items;

  const markRead = async (id: string) => {
    try {
      await updateDoc(doc(db, 'notifications', id), { read: true });
    } catch {
      // ignore permission errors if already read
    }
  };

  const markAllRead = async () => {
    const unread = items.filter((i) => !i.read);
    await Promise.all(unread.map((u) => markRead(u.id)));
  };

  const handleOpenItem = async (item: NotificationDoc) => {
    if (!item.read) await markRead(item.id);
    setOpen(false);
    if (effectiveRole === 'owner') navigate('/admin/finance');
    else if (effectiveRole === 'staff') navigate('/staff/caja');
    else navigate('/mi-credito');
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={`Notificaciones (${unreadCount} sin leer)`}
        className={`press-scale relative flex h-11 w-11 items-center justify-center rounded-xl border border-[#1e293b] bg-[#0f172a] text-slate-300 hover:border-[#334155] hover:text-white ${
          ringing ? 'animate-alba-bell' : ''
        }`}
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#f97316] px-1 text-[10px] font-extrabold text-slate-950">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="animate-alba-sheet absolute right-0 z-50 mt-2 w-80 overflow-hidden rounded-[20px] border border-[#334155] bg-[#0f172a] shadow-2xl">
          <div className="flex items-center justify-between border-b border-[#1e293b] px-4 py-3">
            <span className="text-xs font-bold text-white">Notificaciones</span>
            <div className="flex items-center gap-2">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={markAllRead}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-orange-400 hover:text-orange-300"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  <span>Marcar todo leído</span>
                </button>
              )}
              <button
                type="button"
                aria-label="Cerrar notificaciones"
                onClick={() => setOpen(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1 border-b border-[#1e293b] p-2">
            <button
              type="button"
              onClick={() => setFilter('todas')}
              className={`rounded-xl py-1.5 text-xs font-bold ${
                filter === 'todas' ? 'bg-[#f97316] text-slate-950' : 'text-slate-400 hover:bg-slate-800'
              }`}
            >
              Todas ({items.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter('sin_leer')}
              className={`rounded-xl py-1.5 text-xs font-bold ${
                filter === 'sin_leer' ? 'bg-[#f97316] text-slate-950' : 'text-slate-400 hover:bg-slate-800'
              }`}
            >
              Sin leer ({unreadCount})
            </button>
          </div>

          <div className="max-h-80 divide-y divide-[#1e293b]/70 overflow-y-auto">
            {visible.length === 0 ? (
              <p className="p-6 text-center text-xs text-slate-400">
                {filter === 'sin_leer' ? 'No tienes notificaciones pendientes.' : 'Aún no tienes notificaciones.'}
              </p>
            ) : (
              visible.slice(0, 20).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleOpenItem(item)}
                  className={`block w-full px-4 py-3 text-left text-xs transition hover:bg-slate-800/60 ${
                    item.read ? 'opacity-65' : 'bg-orange-500/5'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-bold text-white">{item.title}</p>
                    <ExternalLink className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" />
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-300">{item.body}</p>
                  <p className="mt-1 text-[10px] text-slate-500">{formatShortDate(item.createdAt)}</p>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
