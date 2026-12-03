import { useState, useMemo } from 'react'
import { Download, Printer, Filter } from 'lucide-react'
import { useStore } from '../../store/useStore'
import { useAuth } from '../../store/useAuth'
import SearchableSelect from '../../components/ui/SearchableSelect'
import { fmtIDR, fmtDate, calcBalance, monthStart, monthEnd } from '../../utils/format'
import { exportLedgerPDF } from '../../utils/exportPDF'
import { exportLedgerExcel } from '../../utils/exportExcel'

export default function LedgerPage() {
  const { coa, journalEntries, journalItems, activeBranchId, openingBalances } = useStore()
  const { appSettings } = useAuth()

  const currentYear = new Date().getFullYear()
  const [selectedCode, setSelectedCode] = useState('')
  const [dateFrom, setDateFrom] = useState(`${currentYear}-01-01`)
  const [dateTo, setDateTo] = useState(`${currentYear}-12-31`)

  const setPresetYTD = () => {
    const y = new Date().getFullYear()
    setDateFrom(`${y}-01-01`)
    setDateTo(`${y}-12-31`)
  }
  const setPresetThisMonth = () => {
    setDateFrom(monthStart())
    setDateTo(monthEnd())
  }
  const setPresetLastMonth = () => {
    const now = new Date()
    const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1)
    setDateFrom(monthStart(prev))
    setDateTo(monthEnd(prev))
  }

  const activeCoa = useMemo(() => (coa || []).filter(a => a && a.isActive && !a.isHeader).sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0)), [coa])
  const selectedAccount = useMemo(() => (coa || []).find(a => a && a.accountCode === selectedCode), [coa, selectedCode])

  const accountOptions = useMemo(() =>
    activeCoa.map(a => ({ value: a.accountCode, label: `${a.accountCode} — ${a.accountName}` })),
    [activeCoa]
  )

  // Build ledger entries with running balance
  const ledgerEntries = useMemo(() => {
    if (!selectedCode) return []

    // Get opening balance for the selected account
    const fiscalYear = new Date(dateFrom).getFullYear()
    const openingBalance = (openingBalances || []).find(
      ob => ob.accountCode === selectedCode &&
        ob.fiscalYear === fiscalYear &&
        (activeBranchId ? ob.branchId === activeBranchId : true)
    )

    const isDebitNormal = (selectedAccount?.naturalBalance || selectedAccount?.normalBalance || (['ASSET', 'EXPENSE'].includes(selectedAccount?.accountType) ? 'DEBIT' : 'CREDIT')) === 'DEBIT'

    // Calculate movements prior to dateFrom in the same fiscal year
    const priorEntries = (journalEntries || []).filter(j =>
      j &&
      (j.status === 'POSTED' || j.status === 'REVERSED') &&
      j.transactionDate >= `${fiscalYear}-01-01` &&
      j.transactionDate < dateFrom &&
      (activeBranchId ? j.branchId === activeBranchId : true)
    )
    const priorEntryIds = new Set(priorEntries.map(j => j.id))
    let priorMovement = 0
    ;(journalItems || []).forEach(i => {
      if (i && i.accountCode === selectedCode && priorEntryIds.has(i.journalEntryId)) {
        const d = parseFloat(i.debit || 0)
        const c = parseFloat(i.credit || 0)
        priorMovement += isDebitNormal ? (d - c) : (c - d)
      }
    })

    const initialObAmount = parseFloat(openingBalance?.openingBalance || 0)
    const totalStartingBalance = initialObAmount + priorMovement

    const relevantEntries = (journalEntries || []).filter(j =>
      j &&
      (j.status === 'POSTED' || j.status === 'REVERSED') &&
      j.transactionDate >= dateFrom &&
      j.transactionDate <= dateTo &&
      (activeBranchId ? j.branchId === activeBranchId : true)
    )
    const entryMap = Object.fromEntries(relevantEntries.map(j => [j.id, j]))

    const lines = (journalItems || [])
      .filter(i => i && i.accountCode === selectedCode && entryMap[i.journalEntryId])
      .map(i => {
        const je = entryMap[i.journalEntryId] || {}
        const lineDesc = i.description && i.description !== je.description
          ? `${i.description}${je.description ? ` — ${je.description}` : ''}`
          : (i.description || je.description || '')
        return {
          ...i,
          transactionDate: je.transactionDate,
          entryNumber: je.entryNumber,
          description: lineDesc,
          entryType: je.entryType,
          createdAt: je.createdAt || je.created_at || je.postedAt || je.posted_at || null,
          debit: parseFloat(i.debit || 0),
          credit: parseFloat(i.credit || 0),
        }
      })
      .sort((a, b) => {
        // 1. Urutkan berdasarkan tanggal transaksi
        const dateComp = (a.transactionDate || '').localeCompare(b.transactionDate || '')
        if (dateComp !== 0) return dateComp

        // 2. Jika tanggal sama, urutkan berdasarkan waktu inputan transaksi (jam:menit)
        const timeA = a.createdAt ? new Date(a.createdAt).getTime() : 0
        const timeB = b.createdAt ? new Date(b.createdAt).getTime() : 0
        if (timeA && timeB && timeA !== timeB) return timeA - timeB

        // 3. Fallback nomor bukti jurnal
        return (a.entryNumber || '').localeCompare(b.entryNumber || '')
      })

    // Add opening balance as first entry if exists or has prior movements
    const allLines = []
    let balance = totalStartingBalance

    if (totalStartingBalance !== 0 || dateFrom > `${fiscalYear}-01-01`) {
      const openingEntry = {
        id: `opening-${selectedCode}`,
        transactionDate: dateFrom,
        entryNumber: 'SALDO AWAL',
        description: `Saldo Awal per ${fmtDate(dateFrom)}`,
        entryType: 'OPENING_BALANCE',
        debit: (isDebitNormal && totalStartingBalance > 0) ? totalStartingBalance : (!isDebitNormal && totalStartingBalance < 0 ? Math.abs(totalStartingBalance) : 0),
        credit: (!isDebitNormal && totalStartingBalance > 0) ? totalStartingBalance : (isDebitNormal && totalStartingBalance < 0 ? Math.abs(totalStartingBalance) : 0),
        runningBalance: totalStartingBalance,
        balanceSide: totalStartingBalance >= 0 ? (isDebitNormal ? 'DEBIT' : 'CREDIT') : (isDebitNormal ? 'CREDIT' : 'DEBIT'),
        isOpeningBalance: true,
      }
      allLines.push(openingEntry)
    }

    // Running balance for transaction lines
    lines.forEach(line => {
      if (isDebitNormal) {
        balance += line.debit - line.credit
      } else {
        balance += line.credit - line.debit
      }
      allLines.push({
        ...line,
        runningBalance: balance,
        balanceSide: balance >= 0 ? (isDebitNormal ? 'DEBIT' : 'CREDIT') : (isDebitNormal ? 'CREDIT' : 'DEBIT'),
        isOpeningBalance: false,
      })
    })

    return allLines
  }, [selectedCode, journalEntries, journalItems, dateFrom, dateTo, activeBranchId, selectedAccount, openingBalances])

  const totalDebit = ledgerEntries.reduce((s, e) => s + (e.isOpeningBalance ? 0 : e.debit), 0)
  const totalCredit = ledgerEntries.reduce((s, e) => s + (e.isOpeningBalance ? 0 : e.credit), 0)
  const endingBalance = ledgerEntries.at(-1)?.runningBalance || 0
  const periodLabel = `${fmtDate(dateFrom)} s/d ${fmtDate(dateTo)}`

  const doExportPDF = () => exportLedgerPDF(selectedAccount?.accountName || selectedCode, ledgerEntries, periodLabel, appSettings)
  const doExportExcel = () => exportLedgerExcel(selectedAccount?.accountName || selectedCode, ledgerEntries, periodLabel, appSettings)

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between">
        <div>
          <h1 className="page-title">Buku Besar (General Ledger)</h1>
          <p className="text-sm text-slate-400 mt-0.5">Rincian transaksi per akun dengan saldo berjalan</p>
        </div>
        {selectedCode && ledgerEntries.length > 0 && (
          <div className="flex gap-2">
            <button className="btn-secondary" onClick={doExportExcel}><Download className="w-4 h-4" />Excel</button>
            <button className="btn-secondary" onClick={doExportPDF}><Printer className="w-4 h-4" />PDF</button>
          </div>
        )}
      </div>

      {/* Filters */}
      <div className="card card-body">
        <div className="flex flex-wrap gap-4 items-end">
          <div className="flex-1 min-w-[240px]">
            <label className="form-label">Pilih Akun</label>
            <SearchableSelect
              value={selectedCode}
              onChange={setSelectedCode}
              options={accountOptions}
              placeholder="— Pilih akun untuk ditampilkan —"
            />
          </div>
          <div>
            <label className="form-label">Dari Tanggal</label>
            <input type="date" className="form-input" value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
          </div>
          <div>
            <label className="form-label">Sampai Tanggal</label>
            <input type="date" className="form-input" value={dateTo} onChange={e => setDateTo(e.target.value)} />
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={setPresetYTD}
              className={`h-9 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                dateFrom === `${currentYear}-01-01` && dateTo === `${currentYear}-12-31`
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-sky-100 text-sky-800 hover:bg-sky-200'
              }`}
            >
              Tahun Ini (YTD)
            </button>
            <button
              type="button"
              onClick={setPresetThisMonth}
              className={`h-9 px-3 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                dateFrom === monthStart() && dateTo === monthEnd()
                  ? 'bg-blue-600 text-white shadow-sm'
                  : 'bg-sky-100 text-sky-800 hover:bg-sky-200'
              }`}
            >
              Bulan Ini
            </button>
            <button
              type="button"
              onClick={setPresetLastMonth}
              className="h-9 px-3 rounded-lg text-xs font-semibold bg-sky-100 text-sky-800 hover:bg-sky-200 transition-all cursor-pointer"
            >
              Bulan Lalu
            </button>
          </div>
        </div>
      </div>

      {/* Account header card */}
      {selectedAccount && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 font-sans">
          <div className="card card-body">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Kode Akun</p>
            <p className="font-extrabold text-xl tracking-tight text-primary-700 font-sans">{selectedAccount.accountCode}</p>
          </div>
          <div className="card card-body">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Nama Akun</p>
            <p className="font-bold text-base text-slate-800 truncate font-sans">{selectedAccount.accountName}</p>
          </div>
          <div className="card card-body">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Total Mutasi Debit</p>
            <p className="font-extrabold text-xl tracking-tight text-blue-700 font-sans">{fmtIDR(totalDebit)}</p>
          </div>
          <div className="card card-body">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">Saldo Akhir Periode</p>
            <p className={`font-extrabold text-xl tracking-tight font-sans ${endingBalance >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>{fmtIDR(Math.abs(endingBalance))}</p>
          </div>
        </div>
      )}

      {/* Inventory Valuation Note for 1-13-% accounts */}
      {selectedCode.startsWith('1-13') && (
        <div className="rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-2.5 text-xs text-blue-800 flex items-center justify-between gap-2">
          <span>
            <strong>Basis Pencatatan Buku Besar Persediaan:</strong> Seluruh penambahan (GRN/Saldo Awal) dan pengurangan pemakaian obat pasien/internal dicatat menggunakan <strong>Harga Beli / HPP (Metode FEFO/FIFO)</strong>, bukan harga jual.
          </span>
          <span className="badge badge-blue text-[10px] font-bold shrink-0">Basis HPP</span>
        </div>
      )}

      {/* Ledger table */}
      {!selectedCode ? (
        <div className="card card-body text-center py-16 text-slate-400">
          <Filter className="w-8 h-8 mx-auto mb-3 opacity-40" />
          <p>Pilih akun di atas untuk melihat buku besar</p>
        </div>
      ) : (
        <div className="card">
          <div className="card-header">
            <span className="section-title">{selectedAccount?.accountName}</span>
            <span className="text-xs text-slate-400">{periodLabel} — {ledgerEntries.length} transaksi</span>
          </div>
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>Tanggal</th>
                  <th>No. Jurnal</th>
                  <th>Keterangan</th>
                  <th className="text-right">Debit</th>
                  <th className="text-right">Kredit</th>
                  <th className="text-right">Saldo</th>
                  <th>D/K</th>
                </tr>
              </thead>
              <tbody>
                {ledgerEntries.length === 0 ? (
                  <tr><td colSpan={7} className="text-center py-10 text-slate-400">Tidak ada transaksi pada periode ini</td></tr>
                ) : ledgerEntries.map((e, i) => (
                  <tr key={e.id || i} className={e.isOpeningBalance ? 'bg-blue-50 font-semibold' : ''}>
                    <td className="text-sm">
                      <div className="font-medium text-slate-800">{fmtDate(e.transactionDate)}</div>
                      {e.createdAt && !e.isOpeningBalance && (
                        <div className="text-[10px] text-slate-400 font-mono">
                          {new Date(e.createdAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} WIB
                        </div>
                      )}
                    </td>
                    <td className={`font-mono text-xs ${e.isOpeningBalance ? 'text-blue-700 font-bold' : 'text-primary-700'}`}>
                      {e.entryNumber}
                    </td>
                    <td className="text-sm max-w-[320px] truncate" title={e.description}>{e.description}</td>
                    <td className="text-right amount-debit text-sm">{e.debit > 0 ? fmtIDR(e.debit) : ''}</td>
                    <td className="text-right amount-credit text-sm">{e.credit > 0 ? fmtIDR(e.credit) : ''}</td>
                    <td className="text-right font-mono font-medium text-sm">{fmtIDR(Math.abs(e.runningBalance))}</td>
                    <td><span className={`badge text-xs ${e.balanceSide === 'DEBIT' ? 'badge-blue' : 'badge-green'}`}>{e.balanceSide}</span></td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-slate-50 font-semibold border-t-2 border-slate-200">
                  <td colSpan={3} className="text-right text-sm py-3 pr-4">TOTAL PERIODE</td>
                  <td className="text-right font-mono text-sm amount-debit py-3">{fmtIDR(totalDebit)}</td>
                  <td className="text-right font-mono text-sm amount-credit py-3">{fmtIDR(totalCredit)}</td>
                  <td className="text-right font-mono text-sm py-3">{fmtIDR(Math.abs(endingBalance))}</td>
                  <td className="py-3"><span className={`badge text-xs ${endingBalance >= 0 ? (selectedAccount?.naturalBalance === 'DEBIT' ? 'badge-blue' : 'badge-green') : 'badge-red'}`}>{endingBalance >= 0 ? selectedAccount?.naturalBalance : 'LAWAN'}</span></td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
