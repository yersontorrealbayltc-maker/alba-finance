import React, { useEffect, useState } from 'react';
import { collection, doc, onSnapshot, query, updateDoc, where } from 'firebase/firestore';
import { Bell, Check, X } from 'lucide-react';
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
  const { firebaseUser } = useAuth();
  const [items, setItems] = useState<NotificationDoc[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!firebaseUser) return;
    const unsub = onSnapshot(
      query(collection(db, 'notifications'), where('recipientUid', '==', firebaseUser.uid)),
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<NotificationDoc, 'id'>) }));
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        setItems(list);
      },
      () => {}
    );
    return () => unsub();
  }, [firebaseUser]);

  if (!firebaseUser) return null;
  const unreadCount = items.filter((i) => !i.read).length;

  const markAsRead = async (id: string) => {
    try {
      await updateDoc(doc(db, 'notifications', id), { read: true });
    } catch {
      // ignore
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        title="Centro de notificaciones"
        className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-slate-300 transition hover:border-orange-500/40 hover:text-orange-300"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-orange-500 px-1 text-[10px] font-extrabold text-slate-950">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 max-w-[90vw] rounded-2xl border border-slate-800 bg-slate-900 p-4 shadow-2xl z-50">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-white">
              Notificaciones ({unreadCount} sin leer)
            </h3>
            <button type="button" onClick={() => setOpen(false)} className="text-slate-400 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
          {items.length === 0 ? (
            <p className="py-4 text-center text-xs text-slate-400">No tienes notificaciones todavía.</p>
          ) : (
            <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
              {items.slice(0, 15).map((n) => (
                <div
                  key={n.id}
                  className={`rounded-xl border p-3 text-xs ${
                    n.read ? 'border-slate-800 bg-slate-950/50 text-slate-400' : 'border-orange-500/30 bg-orange-500/10 text-slate-100'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-bold text-white">{n.title}</p>
                    {!n.read && (
                      <button
                        type="button"
                        onClick={() => markAsRead(n.id)}
                        title="Marcar como leída"
                        className="rounded-lg bg-slate-800 p-1 text-emerald-400 hover:bg-slate-700"
                      >
                        <Check className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed">{n.body}</p>
                  <p className="mt-1 text-[10px] text-slate-500">{formatShortDate(n.createdAt)}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
