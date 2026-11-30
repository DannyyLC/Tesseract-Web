'use client';

import { useEffect, useState, useRef } from 'react';
import Image from 'next/image';
import { AnimatePresence, motion } from 'framer-motion';
import { useTranslations } from 'next-intl';
import { Link, usePathname, useRouter } from '@/i18n/routing';
import { useAuth, useLogout } from '@/hooks/identity/use-auth';
import { LogoLoader } from '@/components/ui/logo-loader';
import { LocaleSwitcher } from '@/components/locale';
import { SecondFactorPrompt } from '@/components/admin/second-factor-prompt';
import { SuperAdminTwoFactorGate } from '@/components/admin/super-admin-two-factor-gate';
import {
  Blocks,
  Building2,
  CalendarClock,
  ChevronLeft,
  Cpu,
  LayoutDashboard,
  Megaphone,
  MessageSquareText,
  ScrollText,
  UserCog,
  Settings,
  LogOut,
  Menu,
  User as UserIcon,
  Workflow,
} from 'lucide-react';

/**
 * Área de super admin: layout propio y mínimo, separado del panel de inquilino.
 */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const t = useTranslations('Admin.Layout');
  const ADMIN_NAV = [
    { label: t('nav.dashboard'), href: '/admin/dashboard', icon: LayoutDashboard },
    { label: t('nav.organizations'), href: '/admin/organizaciones', icon: Building2 },
    { label: t('nav.workflows'), href: '/admin/workflows', icon: Workflow },
    { label: t('nav.announcements'), href: '/admin/anuncios', icon: Megaphone },
    { label: t('nav.auditLog'), href: '/admin/bitacora', icon: ScrollText },
    { label: t('nav.platformEvents'), href: '/admin/eventos', icon: CalendarClock },
    { label: t('nav.supportTeam'), href: '/admin/equipo', icon: UserCog },
    { label: t('nav.integrations'), href: '/admin/integraciones', icon: Blocks },
    { label: t('nav.whatsappTemplates'), href: '/admin/wb-templates', icon: MessageSquareText },
    { label: t('nav.llmModels'), href: '/admin/llm-models', icon: Cpu },
    { label: t('nav.settings'), href: '/admin/configuracion', icon: Settings },
  ];
  const { data: user, isLoading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const logout = useLogout();

  const [mobileOpen, setMobileOpen] = useState(false);
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [showProfileMenu, setShowProfileMenu] = useState(false);

  const profileMenuRef = useRef<HTMLDivElement>(null);

  const isSuperAdmin = user?.role === 'SUPER_ADMIN';

  useEffect(() => {
    if (!isLoading && !isSuperAdmin) {
      router.replace(user ? '/dashboard' : '/login');
    }
  }, [isLoading, isSuperAdmin, user, router]);

  // Cerrar el drawer al navegar.
  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  // Cerrar menu de perfil al clickear fuera
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (profileMenuRef.current && !profileMenuRef.current.contains(event.target as Node)) {
        setShowProfileMenu(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  if (isLoading || !isSuperAdmin) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-dashboard-background">
        <LogoLoader text={t('checkingAccess')} />
      </div>
    );
  }

  // Sin segundo factor no hay panel: el backend rechaza todas las rutas de admin, así que se
  // muestra directamente la pantalla para activarlo.
  if (!user?.twoFactorEnabled) {
    return <SuperAdminTwoFactorGate onLogout={() => logout.mutate()} />;
  }

  const sidebar = (
    <div
      className={`flex h-full flex-col border-r border-border bg-surface transition-all duration-300 ${isCollapsed ? 'w-20' : 'w-[280px] lg:w-[260px]'}`}
    >
      {/* Mismo header que el sidebar del panel de usuario: logo a la izquierda y el control de
          plegado a la derecha. */}
      <div
        className={`flex h-16 shrink-0 items-center justify-between border-b border-border ${
          isCollapsed ? 'px-2' : 'px-4'
        }`}
      >
        <Link href="/admin/dashboard" className="flex min-w-0 items-center gap-3 overflow-hidden">
          <div className="relative h-9 w-9 flex-shrink-0">
            <Image
              src="/favicon.svg"
              alt="Tesseract"
              fill
              loading="eager"
              className="object-contain [filter:var(--logo-filter)]"
            />
          </div>
          {!isCollapsed && (
            <span className="truncate whitespace-nowrap text-lg font-bold text-text-primary">
              {t('brandName')}
            </span>
          )}
        </Link>

        <button
          onClick={() => {
            if (window.innerWidth < 1024) {
              setMobileOpen(false);
            } else {
              setIsCollapsed(!isCollapsed);
            }
          }}
          className={`flex-shrink-0 rounded-lg text-text-tertiary transition-all hover:bg-surface-secondary hover:text-text-primary ${
            isCollapsed ? 'p-1' : 'p-1.5'
          }`}
          data-tooltip={isCollapsed ? t('expandMenu') : t('collapseMenu')}
          aria-label={isCollapsed ? t('expandMenu') : t('collapseMenu')}
        >
          <ChevronLeft size={isCollapsed ? 16 : 18} className={isCollapsed ? 'rotate-180' : ''} />
        </button>
      </div>

      {/* Compacto a propósito: con tantas secciones, a tamaño normal el menú se vuelve difícil
          de recorrer de un vistazo. */}
      <nav className="flex-1 overflow-y-auto overflow-x-hidden px-3 py-3">
        <ul className="space-y-0.5">
          {ADMIN_NAV.map((item) => {
            const active = pathname.startsWith(item.href);
            const Icon = item.icon;
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  data-tooltip={isCollapsed ? item.label : undefined}
                  className={`flex items-center gap-2.5 rounded-lg px-3 py-1.5 text-sm transition-all ${
                    active
                      ? 'bg-accent text-text-inverse'
                      : 'text-text-secondary hover:bg-surface-secondary hover:text-text-primary'
                  } ${isCollapsed ? 'justify-center' : ''}`}
                >
                  <Icon size={16} className="shrink-0" />
                  {!isCollapsed && (
                    <span className="overflow-hidden whitespace-nowrap font-medium">
                      {item.label}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {/* Perfil de usuario al fondo */}
      <div className="relative shrink-0 border-t border-border p-2" ref={profileMenuRef}>
        <AnimatePresence>
          {showProfileMenu && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 10 }}
              transition={{ duration: 0.15 }}
              className="absolute bottom-full left-2 right-2 mb-2 overflow-hidden rounded-2xl border border-border bg-surface py-1 shadow-md"
            >
              {!isCollapsed && (
                <div className="flex items-center justify-between gap-2 px-4 py-2">
                  <LocaleSwitcher />
                </div>
              )}
              <Link
                href="/admin/perfil"
                onClick={() => setShowProfileMenu(false)}
                className="flex w-full items-center gap-3 px-4 py-2 text-sm text-text-primary transition-colors hover:bg-surface-secondary"
              >
                <UserIcon size={16} />
                {!isCollapsed && <span>{t('profile')}</span>}
              </Link>
              <button
                onClick={() => logout.mutate()}
                className="flex w-full items-center gap-3 px-4 py-2 text-sm text-danger-600 transition-colors hover:bg-surface-secondary"
              >
                <LogOut size={16} />
                {!isCollapsed && <span>{t('logout')}</span>}
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        <button
          onClick={() => setShowProfileMenu(!showProfileMenu)}
          className={`flex w-full items-center rounded-xl px-3 py-2 transition-colors hover:bg-surface-secondary ${
            isCollapsed ? 'justify-center' : 'gap-3'
          }`}
        >
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--surface-tint)] text-text-primary">
            <UserIcon size={16} />
          </div>
          {!isCollapsed && (
            <div className="flex min-w-0 flex-1 flex-col text-left">
              <span className="truncate text-sm font-medium text-text-primary">
                {user?.name || t('userFallback')}
              </span>
              <span className="truncate text-xs text-text-secondary">{user?.email || ''}</span>
            </div>
          )}
        </button>
      </div>
    </div>
  );

  return (
    <div
      className="min-h-screen bg-dashboard-background"
      // Ancho actual del sidebar como variable CSS: la usan elementos `fixed` de
      // páginas hijas (como la barra de guardar del editor de workflows) para no
      // quedar tapados por el sidebar ni tener que hardcodear su ancho — con
      // `isCollapsed` viviendo solo acá, no hay otra forma de que se enteren.
      style={{ '--admin-sidebar-w': isCollapsed ? '80px' : '260px' } as React.CSSProperties}
    >
      {/* Sidebar fijo (desktop) */}
      <aside
        className={`fixed left-0 top-0 z-40 hidden h-screen transition-all duration-300 lg:block ${isCollapsed ? 'w-20' : 'w-[260px]'}`}
      >
        {sidebar}
      </aside>

      {/* Top bar con hamburguesa (solo móvil) */}
      <header className="bg-surface/80 fixed inset-x-0 top-0 z-30 flex h-14 items-center gap-3 border-b border-border px-4 backdrop-blur-xl lg:hidden">
        <button
          aria-label={t('openMenu')}
          onClick={() => setMobileOpen(true)}
          className="rounded-lg p-2 text-text-secondary hover:bg-surface-secondary hover:text-text-primary"
        >
          <Menu size={20} />
        </button>
        <div className="flex flex-1 items-center gap-2">
          <div className="relative h-6 w-6 shrink-0">
            <Image
              src="/favicon.svg"
              alt="Tesseract"
              fill
              loading="eager"
              className="object-contain [filter:var(--logo-filter)]"
            />
          </div>
          <span className="text-sm font-semibold text-text-primary">{t('brandName')}</span>
        </div>
        {/* Sin selector de idioma aquí: ya está en el menú del perfil, al fondo del drawer. */}
      </header>

      {/* Drawer móvil */}
      <AnimatePresence>
        {mobileOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="bg-overlay fixed inset-0 z-40 backdrop-blur-sm lg:hidden"
              onClick={() => setMobileOpen(false)}
            />
            <motion.div
              initial={{ x: -280 }}
              animate={{ x: 0 }}
              exit={{ x: -280 }}
              transition={{ type: 'spring', damping: 25, stiffness: 300 }}
              className="fixed left-0 top-0 z-50 h-screen lg:hidden"
            >
              {sidebar}
            </motion.div>
          </>
        )}
      </AnimatePresence>

      {/* Contenido */}
      <main
        className={`min-h-screen pt-14 transition-all duration-300 lg:pt-0 ${isCollapsed ? 'lg:pl-20' : 'lg:pl-[260px]'}`}
      >
        <div className="p-4 md:p-6 lg:p-8">{children}</div>
        <SecondFactorPrompt />
      </main>
    </div>
  );
}
