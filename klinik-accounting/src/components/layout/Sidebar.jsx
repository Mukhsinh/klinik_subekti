import { NavLink, useNavigate, useLocation } from 'react-router-dom'
import {
  LayoutDashboard, BookOpen, FileText, BarChart3,
  Package, ShoppingCart, TrendingUp,
  Building2, Users, ChevronDown, ChevronRight,
  Scale, FileBarChart, Layers, Wallet, ArrowRightLeft,
  Settings, UserCog, ClipboardList, Activity, LogOut, Stethoscope,
  Boxes, FolderInput, ClipboardCheck, Calculator, CreditCard, FileSpreadsheet, TrendingDown, BookMarked, RefreshCw,
  Store, Percent, Tag, PanelLeftClose, PanelLeftOpen, X
} from 'lucide-react'
import { useState, useRef, useEffect } from 'react'
import { useAuth } from '../../store/useAuth'

// ── Role-based menu visibility ──────────────────────────────
// roles: admin | keuangan | gudang
const NAV = [
  { to: '/dashboard', icon: LayoutDashboard, label: 'Dashboard', roles: ['admin', 'keuangan', 'gudang'] },
  {
    label: 'Akuntansi', icon: BookOpen, roles: ['admin', 'keuangan'], children: [
      { to: '/coa', icon: Layers, label: 'Bagan Akun (COA)' },
      { to: '/opening-balance', icon: BookMarked, label: 'Saldo Awal' },
      { to: '/journal', icon: FileText, label: 'Jurnal Umum' },
      { to: '/ledger', icon: BookOpen, label: 'Buku Besar' },
      { to: '/ap-ledger', icon: BookMarked, label: 'Buku Pembantu Utang' },
      { to: '/trial-balance', icon: Scale, label: 'Neraca Saldo' },
    ]
  },
  {
    label: 'Laporan Keuangan', icon: BarChart3, roles: ['admin', 'keuangan'], children: [
      { to: '/income-statement', icon: TrendingUp, label: 'Laba Rugi' },
      { to: '/equity-changes', icon: RefreshCw, label: 'Perubahan Ekuitas' },
      { to: '/balance-sheet', icon: FileBarChart, label: 'Neraca' },
      { to: '/cash-flow', icon: ArrowRightLeft, label: 'Arus Kas' },
    ]
  },
  {
    label: 'Transaksi', icon: CreditCard, roles: ['admin'], children: [
      { to: '/billing', icon: Store, label: 'Kasir & Billing' },
      { to: '/billing-report', icon: FileSpreadsheet, label: 'Laporan Billing' },
    ]
  },
  { to: '/expenses', icon: Wallet, label: 'Pengeluaran', roles: ['admin', 'keuangan'] },
  {
    label: 'Inventory', icon: Package, roles: ['admin', 'keuangan', 'gudang'], children: [
      { to: '/inventory', icon: Package, label: 'Master Item' },
      { to: '/inventory/item-opening-balance', icon: BookMarked, label: 'Saldo Awal Item' },
      { to: '/grn', icon: ShoppingCart, label: 'Penerimaan Stock' },
      { to: '/stock-outflow', icon: TrendingDown, label: 'Pengeluaran Stok' },
      { to: '/stock-ledger', icon: BarChart3, label: 'Kartu Stok' },
    ]
  },
  {
    label: 'Aset', icon: Boxes, roles: ['admin', 'keuangan'], children: [
      { to: '/assets/inventory', icon: ClipboardCheck, label: 'Inventarisasi Aset' },
      { to: '/assets/mutations', icon: FolderInput, label: 'Mutasi Aset' },
      { to: '/assets/card', icon: FileBarChart, label: 'Kartu Inventaris Aset' },
      { to: '/assets/depreciation', icon: Calculator, label: 'Kalkulasi Penyusutan' },
    ]
  },
  {
    label: 'Pajak', icon: FileText, roles: ['admin', 'keuangan'], children: [
      { to: '/tax-pph21', icon: Users, label: 'PPh 21 Dokter' },
      { to: '/tax-ppn', icon: Percent, label: 'PPN Obat' },
    ]
  },
  {
    label: 'Pengaturan', icon: Settings, roles: ['admin', 'keuangan'], children: [
      { to: '/settings/app', icon: Settings, label: 'Pengaturan Aplikasi', roles: ['admin'] },
      { to: '/settings/users', icon: UserCog, label: 'Manajemen Pengguna', roles: ['admin'] },
      { to: '/settings/doctors', icon: Stethoscope, label: 'Manajemen Dokter', roles: ['admin'] },
      { to: '/settings/service-tariffs', icon: Tag, label: 'Manajemen Tarif Layanan', roles: ['admin'] },
      { to: '/settings/vendors', icon: Building2, label: 'Manajemen Vendor', roles: ['admin'] },
      { to: '/settings/audit', icon: ClipboardList, label: 'Audit Trail', roles: ['admin'] },
    ]
  },
]

function ExpandedNavItem({ item, userRole, depth = 0, onNavigate }) {
  const [open, setOpen] = useState(true)
  const pl = depth === 0 ? 'pl-3.5' : 'pl-3'

  if (item.roles && !item.roles.includes(userRole)) return null

  if (item.children) {
    const visibleChildren = item.children.filter(c => !c.roles || c.roles.includes(userRole))
    if (visibleChildren.length === 0) return null

    return (
      <div>
        <button
          type="button"
          onClick={() => setOpen(o => !o)}
          className="w-full flex items-center gap-2.5 px-3.5 py-2 text-sm font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100/80 rounded-lg transition-colors cursor-pointer"
        >
          <item.icon className="w-4 h-4 flex-shrink-0 text-slate-500" />
          <span className="flex-1 text-left truncate">{item.label}</span>
          {open ? <ChevronDown className="w-3.5 h-3.5 text-slate-400" /> : <ChevronRight className="w-3.5 h-3.5 text-slate-400" />}
        </button>
        {open && (
          <div className="ml-4 mt-0.5 border-l border-slate-200 pl-2 space-y-0.5">
            {visibleChildren.map(child => (
              <ExpandedNavItem key={child.to} item={child} userRole={userRole} depth={1} onNavigate={onNavigate} />
            ))}
          </div>
        )}
      </div>
    )
  }

  return (
    <NavLink
      to={item.to}
      end
      onClick={onNavigate}
      className={({ isActive }) =>
        `flex items-center gap-2.5 ${pl} pr-3 py-2 text-sm rounded-lg transition-colors ` +
        (isActive
          ? 'bg-primary-50 text-primary-700 font-semibold'
          : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80')
      }
    >
      <item.icon className="w-4 h-4 flex-shrink-0" />
      <span className="truncate">{item.label}</span>
    </NavLink>
  )
}

function CollapsedNavItem({ item, userRole, activeFlyout, setActiveFlyout }) {
  const location = useLocation()
  const btnRef = useRef(null)
  const [flyoutTop, setFlyoutTop] = useState(0)

  if (item.roles && !item.roles.includes(userRole)) return null

  const visibleChildren = item.children
    ? item.children.filter(c => !c.roles || c.roles.includes(userRole))
    : null

  if (item.children && visibleChildren.length === 0) return null

  const isGroupActive = visibleChildren
    ? visibleChildren.some(c => location.pathname === c.to || location.pathname.startsWith(c.to + '/'))
    : false

  const isFlyoutOpen = activeFlyout === item.label

  const computeTop = () => {
    if (!btnRef.current) return
    const rect = btnRef.current.getBoundingClientRect()
    const estimatedHeight = visibleChildren ? Math.min(340, 44 + visibleChildren.length * 38) : 36
    const maxTop = Math.max(12, window.innerHeight - estimatedHeight - 16)
    setFlyoutTop(Math.min(rect.top, maxTop))
  }

  const handleOpenFlyout = () => {
    computeTop()
    setActiveFlyout(item.label)
  }

  if (visibleChildren) {
    return (
      <div
        className="relative flex justify-center"
        onMouseEnter={handleOpenFlyout}
        onMouseLeave={() => setActiveFlyout(null)}
      >
        <button
          ref={btnRef}
          type="button"
          onClick={() => {
            if (isFlyoutOpen) {
              setActiveFlyout(null)
            } else {
              handleOpenFlyout()
            }
          }}
          title={item.label}
          className={`w-10 h-10 rounded-xl flex items-center justify-center transition-all duration-150 cursor-pointer relative ${
            isGroupActive
              ? 'bg-primary-600 text-white shadow-sm'
              : isFlyoutOpen
                ? 'bg-slate-100 text-primary-700'
                : 'text-slate-500 hover:text-primary-700 hover:bg-slate-100'
          }`}
        >
          <item.icon className="w-[18px] h-[18px]" />
        </button>

        {isFlyoutOpen && (
          <div
            style={{ top: `${flyoutTop}px`, left: '72px' }}
            className="fixed z-50 pl-2"
            onMouseEnter={() => setActiveFlyout(item.label)}
            onMouseLeave={() => setActiveFlyout(null)}
          >
            <div className="w-56 bg-white rounded-xl shadow-xl border border-slate-200/90 py-2 overflow-hidden">
              <div className="px-3.5 py-1.5 mb-1 border-b border-slate-100 flex items-center gap-2">
                <item.icon className="w-3.5 h-3.5 text-primary-600" />
                <span className="text-xs font-bold text-slate-800 tracking-wide">{item.label}</span>
              </div>
              <div className="px-1.5 space-y-0.5 max-h-72 overflow-y-auto">
                {visibleChildren.map(child => (
                  <NavLink
                    key={child.to}
                    to={child.to}
                    end
                    onClick={() => setActiveFlyout(null)}
                    className={({ isActive }) =>
                      `flex items-center gap-2.5 px-2.5 py-2 text-xs rounded-lg transition-colors ` +
                      (isActive
                        ? 'bg-primary-50 text-primary-700 font-semibold'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100/80')
                    }
                  >
                    <child.icon className="w-3.5 h-3.5 flex-shrink-0" />
                    <span className="truncate">{child.label}</span>
                  </NavLink>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div
      className="relative flex justify-center"
      onMouseEnter={handleOpenFlyout}
      onMouseLeave={() => setActiveFlyout(null)}
    >
      <NavLink
        ref={btnRef}
        to={item.to}
        end
        title={item.label}
        onClick={() => setActiveFlyout(null)}
        className={({ isActive }) =>
          `w-10 h-10 rounded-xl flex items-center justify-center transition-all duration-150 ` +
          (isActive
            ? 'bg-primary-600 text-white shadow-sm'
            : 'text-slate-500 hover:text-primary-700 hover:bg-slate-100')
        }
      >
        <item.icon className="w-[18px] h-[18px]" />
      </NavLink>

      {isFlyoutOpen && (
        <div
          style={{ top: `${flyoutTop + 4}px`, left: '72px' }}
          className="fixed z-50 pl-2 pointer-events-none"
        >
          <div className="px-3 py-1.5 rounded-lg bg-slate-800 text-white text-xs font-semibold shadow-lg whitespace-nowrap">
            {item.label}
          </div>
        </div>
      )}
    </div>
  )
}

export default function Sidebar({ collapsed, onToggleCollapse, mobileOpen, onCloseMobile }) {
  const { currentUser, appSettings, logout } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const role = currentUser?.role || 'gudang'
  const [activeFlyout, setActiveFlyout] = useState(null)

  useEffect(() => {
    setActiveFlyout(null)
  }, [location.pathname, collapsed])

  const handleLogout = () => {
    logout()
    navigate('/login')
  }

  return (
    <>
      {/* Mobile Backdrop Overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px] z-30 lg:hidden transition-opacity"
          onClick={onCloseMobile}
        />
      )}

      <aside
        className={`fixed top-0 left-0 h-full bg-white border-r border-slate-200 flex flex-col z-40 transition-all duration-300 ease-in-out shadow-sm lg:shadow-none
          ${mobileOpen ? 'translate-x-0 w-64' : '-translate-x-full lg:translate-x-0'}
          ${collapsed ? 'lg:w-[72px]' : 'lg:w-64'}
        `}
      >
        {/* Logo & Collapse Button */}
        <div className={`h-16 flex items-center border-b border-slate-100 flex-shrink-0 transition-all duration-300 ${collapsed ? 'lg:justify-center lg:px-2 px-4 gap-3' : 'justify-between px-4 gap-2'}`}>
          <div className={`flex items-center gap-2.5 min-w-0 ${collapsed ? 'lg:justify-center' : ''}`}>
            {appSettings?.logoUrl ? (
              <div
                onClick={collapsed ? onToggleCollapse : undefined}
                title={collapsed ? 'Tampilkan sidebar penuh' : (appSettings?.appName || 'Klinik Subekti')}
                className={`w-9 h-9 rounded-xl flex items-center justify-center flex-shrink-0 overflow-hidden bg-slate-50 border border-slate-100 ${collapsed ? 'lg:cursor-pointer lg:hover:ring-2 lg:hover:ring-primary-200 transition' : ''}`}
              >
                <img src={appSettings.logoUrl} alt="Logo" className="w-full h-full object-contain" />
              </div>
            ) : (
              <div
                onClick={collapsed ? onToggleCollapse : undefined}
                title={collapsed ? 'Tampilkan sidebar penuh' : (appSettings?.appName || 'Klinik Subekti')}
                className={`w-9 h-9 bg-primary-600 rounded-xl flex items-center justify-center flex-shrink-0 ${collapsed ? 'lg:cursor-pointer lg:hover:bg-primary-700 transition' : ''}`}
              >
                <Activity className="w-4 h-4 text-white" />
              </div>
            )}
            <div className={`min-w-0 ${collapsed ? 'lg:hidden' : ''}`}>
              <p className="text-sm font-bold text-slate-800 truncate">{appSettings?.appName || 'Klinik Akuntansi Akapro'}</p>
              <p className="text-[11px] text-slate-400">Sistem Akuntansi</p>
            </div>
          </div>

          {/* Desktop Collapse Button (visible when expanded) */}
          {!collapsed && (
            <button
              type="button"
              onClick={onToggleCollapse}
              title="Mode Ringkas (Hanya Ikon)"
              className="hidden lg:inline-flex items-center justify-center w-7 h-7 rounded-lg text-slate-400 hover:text-primary-700 hover:bg-primary-50 transition-colors flex-shrink-0 cursor-pointer"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          )}

          {/* Mobile Close Button */}
          <button
            type="button"
            onClick={onCloseMobile}
            title="Tutup Menu"
            className="lg:hidden inline-flex items-center justify-center w-8 h-8 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors flex-shrink-0 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation */}
        <nav className={`flex-1 overflow-y-auto py-3.5 ${collapsed ? 'lg:px-2 lg:space-y-1.5 px-3 space-y-0.5' : 'px-3 space-y-0.5'}`}>
          {NAV.map((item, i) => (
            <div key={item.to || item.label + i}>
              {/* Desktop collapsed icon-only view */}
              {collapsed && (
                <div className="hidden lg:block">
                  <CollapsedNavItem
                    item={item}
                    userRole={role}
                    activeFlyout={activeFlyout}
                    setActiveFlyout={setActiveFlyout}
                  />
                </div>
              )}
              {/* Full expanded view (always on mobile drawer, or desktop when not collapsed) */}
              <div className={collapsed ? 'lg:hidden' : ''}>
                <ExpandedNavItem
                  item={item}
                  userRole={role}
                  onNavigate={onCloseMobile}
                />
              </div>
            </div>
          ))}
        </nav>

        {/* Expand button when collapsed on desktop */}
        {collapsed && (
          <div className="hidden lg:flex justify-center py-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onToggleCollapse}
              title="Tampilkan Sidebar Penuh"
              className="w-10 h-9 rounded-xl flex items-center justify-center text-primary-600 bg-primary-50 hover:bg-primary-100 transition-colors cursor-pointer"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* User info & logout */}
        <div className={`py-3 border-t border-slate-100 flex-shrink-0 ${collapsed ? 'lg:px-2 px-3' : 'px-3'}`}>
          {collapsed ? (
            <>
              <div className="hidden lg:flex flex-col items-center gap-2">
                <div
                  className="w-8 h-8 rounded-full bg-primary-100 flex items-center justify-center flex-shrink-0"
                  title={`${currentUser?.name || 'Administrator'} (${currentUser?.role || 'admin'})`}
                >
                  <span className="text-primary-700 font-bold text-xs">
                    {currentUser?.name?.charAt(0).toUpperCase() || 'A'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="w-9 h-8 flex items-center justify-center hover:bg-red-50 hover:text-red-600 rounded-lg transition-colors text-slate-400 cursor-pointer"
                  title="Keluar"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
              <div className="flex lg:hidden items-center gap-2.5 px-2">
                <div className="w-7 h-7 rounded-full bg-primary-100 flex items-center justify-center flex-shrink-0">
                  <span className="text-primary-700 font-bold text-xs">
                    {currentUser?.name?.charAt(0).toUpperCase() || 'A'}
                  </span>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-slate-700 truncate">{currentUser?.name || 'Administrator'}</p>
                  <p className="text-xs text-slate-400 capitalize">{currentUser?.role || 'admin'}</p>
                </div>
                <button onClick={handleLogout} className="p-1.5 hover:bg-red-50 hover:text-red-600 rounded-lg transition-colors text-slate-400" title="Keluar">
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </div>
            </>
          ) : (
            <div className="flex items-center gap-2.5 px-2">
              <div className="w-7 h-7 rounded-full bg-primary-100 flex items-center justify-center flex-shrink-0">
                <span className="text-primary-700 font-bold text-xs">
                  {currentUser?.name?.charAt(0).toUpperCase() || 'A'}
                </span>
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-slate-700 truncate">{currentUser?.name || 'Administrator'}</p>
                <p className="text-xs text-slate-400 capitalize">{currentUser?.role || 'admin'}</p>
              </div>
              <button onClick={handleLogout} className="p-1.5 hover:bg-red-50 hover:text-red-600 rounded-lg transition-colors text-slate-400 cursor-pointer" title="Keluar">
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </aside>
    </>
  )
}
