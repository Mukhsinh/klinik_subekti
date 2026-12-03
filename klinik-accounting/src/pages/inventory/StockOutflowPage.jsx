import { useState, useMemo, useEffect, useRef } from 'react'
import { useStore } from '../../store/useStore'
import { supabase } from '../../lib/supabase'
import {
  fetchStockLedger,
  fetchStockOutflows,
  fetchStockOutflowItems,
  insertStockOutflow,
  insertStockOutflowItems,
  updateStockOutflow,
  fetchBillings,
  fetchAllBillingItems,
  fetchPharmacyItems,
  fetchBatches,
  updateBatchQty,
  insertStockLedger,
  upsertJournalEntry,
  insertJournalItems,
  fetchBranches,
  insertBillingItems,
  updateBilling,
  deleteBillingItemsByBilling,
  deleteStockOutflowItemByBillingAndItem,
} from '../../lib/db'
import { Plus, Eye, Trash2, CheckCircle, Package, TrendingDown, Layers, Pill, Stethoscope, UserCheck, AlertCircle, Pencil, Lock, FileText, FileSpreadsheet, XCircle, ShieldCheck, Download, Filter } from 'lucide-react'
import Modal from '../../components/ui/Modal'
import SearchInput from '../../components/ui/SearchInput'
import SearchableSelect from '../../components/ui/SearchableSelect'
import { StatusBadge } from '../../components/ui/Badge'
import { fmtIDR, fmtDate, fmtNum, todayISO } from '../../utils/format'
import { getAccountCode } from '../../utils/accountMapping'
import {
  calculateFifoValuation,
  depleteFefoPhysicalStock,
  getAvailableStockAsOfDate,
} from '../../lib/inventoryEngine'
import { exportCancelledMedicineOutflowPDF, exportStockOutflowPDF } from '../../utils/exportPDF'
import { exportCancelledMedicineOutflowExcel, exportStockOutflowExcel } from '../../utils/exportExcel'
import toast from 'react-hot-toast'
import { v4 as uuidv4 } from 'uuid'

const OUTFLOW_TYPES = [
  { value: 'PATIENT_MEDICINE', label: 'Pengeluaran Obat Pasien (Apotek/Farmasi)' },
  { value: 'INTERNAL_USE', label: 'Pemakaian Internal / Operasional' },
  { value: 'DONATION', label: 'Donasi' },
  { value: 'SAMPLE', label: 'Sampel Gratis' },
  { value: 'WASTE', label: 'Barang Rusak/Terbuang' },
  { value: 'OTHER', label: 'Lainnya' }
]

export default function StockOutflowPage() {
  const {
    pharmacyItems, invBatches, stockLedger, stockOutflows, stockOutflowItems, billings, billingItems,
    branches, activeBranchId, refreshAll, doctors, appSettings
  } = useStore()

  const [modal, setModal] = useState(null)
  const [selected, setSelected] = useState(null)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [activeViewTab, setActiveViewTab] = useState('ALL') // 'ALL', 'PATIENT_MEDICINE', 'INTERNAL', 'BILLING'

  // Form states - Outflow Manual
  const [outflowDate, setOutflowDate] = useState(todayISO())
  const [outflowType, setOutflowType] = useState('INTERNAL_USE')
  const [description, setDescription] = useState('')
  const [items, setItems] = useState([])
  const [isSaving, setIsSaving] = useState(false)
  const isSavingRef = useRef(false)

  // Form states - Pengeluaran Obat Pasien (Apotek / Farmasi)
  const [selectedBillingId, setSelectedBillingId] = useState('')
  const [patientVisitFilterDate, setPatientVisitFilterDate] = useState('')
  const [patientMedItems, setPatientMedItems] = useState([])
  const [patientMedDate, setPatientMedDate] = useState(todayISO())
  const [isSavingPatientMed, setIsSavingPatientMed] = useState(false)
  const isSavingPatientMedRef = useRef(false)
  const [editingPatientOutflow, setEditingPatientOutflow] = useState(null)

  // Filter states - Laporan Obat Batal Periksa
  const [cancelMedFilterType, setCancelMedFilterType] = useState('ALL')
  const [cancelMedStartDate, setCancelMedStartDate] = useState(todayISO())
  const [cancelMedEndDate, setCancelMedEndDate] = useState(todayISO())
  const [cancelMedMonth, setCancelMedMonth] = useState(new Date().getMonth() + 1)
  const [cancelMedYear, setCancelMedYear] = useState(new Date().getFullYear())

  // Filter states - Unduh Laporan Pengeluaran Stok (Excel & PDF)
  const [exportPeriodType, setExportPeriodType] = useState('ALL')
  const [exportStartDate, setExportStartDate] = useState(todayISO())
  const [exportEndDate, setExportEndDate] = useState(todayISO())
  const [exportMonth, setExportMonth] = useState(new Date().getMonth() + 1)
  const [exportYear, setExportYear] = useState(new Date().getFullYear())
  const [exportOutflowType, setExportOutflowType] = useState('ALL')
  const [exportStatusFilter, setExportStatusFilter] = useState('ALL')
  const [exportSearch, setExportSearch] = useState('')

  const activeBranch = useMemo(
    () => (branches || []).find(b => b.id === activeBranchId) || (branches || [])[0] || null,
    [branches, activeBranchId]
  )

  const effectiveBranchId = useMemo(() => {
    return activeBranchId || (branches && branches[0]?.id) || 'f265df27-e277-4775-8b1d-5f28e585599a'
  }, [activeBranchId, branches])

  const outflows = stockOutflows || []
  const outflowItems = stockOutflowItems || []

  const outflowNumber = useMemo(() => {
    const d = new Date()
    const ym = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`
    return `OUT/${ym}/${String((outflows || []).length + 1).padStart(5, '0')}`
  }, [outflows])

  const activePharmacyItems = useMemo(() => {
    const list = pharmacyItems || []
    return list.filter(i => (i.isActive !== false && i.is_active !== false))
  }, [pharmacyItems])

  const activeBatches = useMemo(() => {
    return invBatches || []
  }, [invBatches])

  const getItemStock = (itemId) => {
    if (!itemId) return 0

    // 1. Calculate stock from inventory batches
    const batchList = activeBatches || []
    const batchStock = batchList
      .filter(b => (b.itemId === itemId || b.item_id === itemId) && Number(b.quantityCurrent ?? b.quantity_current ?? 0) > 0)
      .reduce((sum, b) => sum + Number(b.quantityCurrent ?? b.quantity_current ?? 0), 0)

    // 2. Calculate stock from stock ledger cards (Kartu Stok)
    const ledgerSource = stockLedger || []
    const bItemsSource = billingItems || []

    const itemLedger = ledgerSource.filter(l => (l.itemId === itemId || l.item_id === itemId))

    const saldoAwal = itemLedger
      .filter(l => (l.transactionType === 'SALDO_AWAL' || l.transaction_type === 'SALDO_AWAL'))
      .reduce((sum, l) => sum + Number(l.quantityIn ?? l.quantity_in ?? 0), 0)

    const penerimaan = itemLedger
      .filter(l => (l.transactionType !== 'SALDO_AWAL' && l.transaction_type !== 'SALDO_AWAL'))
      .reduce((sum, l) => sum + Number(l.quantityIn ?? l.quantity_in ?? 0), 0)

    const pengeluaran = itemLedger
      .reduce((sum, l) => sum + Number(l.quantityOut ?? l.quantity_out ?? 0), 0)

    const processedBillingKeys = new Set(
      itemLedger.filter(l => (l.transactionType === 'BILLING' || l.transaction_type === 'BILLING')).map(l => l.referenceNumber || l.reference_number)
    )

    let extraBillingOut = 0
    if (Array.isArray(bItemsSource)) {
      bItemsSource.forEach(bi => {
        const biItemId = bi.pharmacyItemId || bi.pharmacy_item_id || bi.itemId || bi.item_id
        if (biItemId === itemId) {
          const billing = (billings || []).find(b => b.id === (bi.billingId || bi.billing_id))
          if (billing && billing.status === 'PAID') {
            const refNo = billing?.billingNumber || billing?.billing_number
            if (!refNo || !processedBillingKeys.has(refNo)) {
              extraBillingOut += Number(bi.quantity || 1)
            }
          }
        }
      })
    }

    const ledgerBalance = Math.max(0, saldoAwal + penerimaan - (pengeluaran + extraBillingOut))

    return batchStock > 0 ? batchStock : ledgerBalance
  }

  // Hitung stok yang benar-benar tersedia PADA TANGGAL TRANSAKSI tertentu (batchDate <= txDate)
  const getItemStockAsOfDate = (itemId, txDate = null) => {
    if (!itemId) return { eligibleStock: 0, totalStock: 0, excludedFutureStock: 0 }
    const itemBatches = (activeBatches || []).filter(
      b => (b.itemId === itemId || b.item_id === itemId) && Number(b.quantityCurrent ?? b.quantity_current ?? 0) > 0
    )
    if (itemBatches.length === 0) {
      const fallbackStk = getItemStock(itemId)
      return { eligibleStock: fallbackStk, totalStock: fallbackStk, excludedFutureStock: 0 }
    }
    const totalStock = itemBatches.reduce((s, b) => s + Number(b.quantityCurrent ?? b.quantity_current ?? 0), 0)
    const eligibleStock = getAvailableStockAsOfDate(itemBatches, txDate)
    return {
      eligibleStock,
      totalStock,
      excludedFutureStock: Math.max(0, totalStock - eligibleStock)
    }
  }

  const pharmacyOptions = useMemo(() =>
    [...activePharmacyItems]
      .sort((a, b) => {
        const stkA = getItemStock(a.id)
        const stkB = getItemStock(b.id)
        if (stkA > 0 && stkB === 0) return -1
        if (stkA === 0 && stkB > 0) return 1
        const nameA = a.itemName || a.item_name || ''
        const nameB = b.itemName || b.item_name || ''
        return nameA.localeCompare(nameB)
      })
      .map(i => {
        const name = i.itemName || i.item_name || 'Item Tanpa Nama'
        const code = i.itemCode || i.item_code || i.skuCode || i.sku_code || '—'
        const cat = i.category || 'Obat'
        const unit = i.baseUnit || i.base_unit || 'Unit'
        const stk = getItemStock(i.id)
        return {
          value: i.id,
          label: name,
          sub: `Kode: ${code} | Kat: ${cat} | Satuan: ${unit}`,
          group: stk > 0 ? 'Item Tersedia (Kartu Stok)' : 'Stok Kosong (0 Unit)',
          stock: stk,
          unit: unit,
          stockBadge: (
            <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold ${stk > 0 ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-500 border border-slate-200'
              }`}>
              {stk > 0 ? `Stok: ${fmtNum(stk)} ${unit}` : `Stok: 0 ${unit}`}
            </span>
          ),
          disabled: false
        }
      }),
    [activePharmacyItems, activeBatches, stockLedger, billingItems, billings]
  )

  // Consolidate billing-related outflows from store stock ledger & billing_items
  const billingOutflows = useMemo(() => {
    const ledgerSource = stockLedger || []
    const billingSource = billings || []
    const bItemsSource = billingItems || []
    const pharmacySource = activePharmacyItems

    const list = []
    const processedKeys = new Set()

    if (Array.isArray(ledgerSource)) {
      ledgerSource
        .filter(s => s.transactionType === 'BILLING' && (s.quantityOut || s.quantity_out) > 0)
        .forEach(s => {
          const sItemId = s.itemId || s.item_id
          const item = pharmacySource.find(p => p.id === sItemId)
          const sRef = s.referenceNumber || s.reference_number || '-'
          const billing = billingSource.find(b => b.billingNumber === sRef || b.billing_number === sRef)
          const key = `${sRef}_${sItemId}`
          processedKeys.add(key)

          const qOut = Number(s.quantityOut ?? s.quantity_out ?? 0)
          const uCost = Number(s.unitCost ?? s.unit_cost ?? 0)
          const isPaid = billing?.status === 'PAID'

          list.push({
            id: s.id,
            date: s.loggedAt || s.logged_at || s.transactionDate || s.transaction_date,
            referenceNumber: sRef,
            itemName: item?.itemName || item?.item_name || 'Obat / BHP Kasir',
            quantity: qOut,
            unitCost: uCost,
            totalValue: Number(s.totalValue ?? s.total_value ?? (qOut * uCost)),
            source: 'BILLING',
            patientName: billing?.patientName || billing?.patient_name || '-',
            isPaid,
            paymentStatus: isPaid ? 'LUNAS' : 'BELUM LUNAS'
          })
        })
    }

    if (Array.isArray(bItemsSource)) {
      bItemsSource
        .filter(bi => bi.itemType === 'PHARMACY' || bi.item_type === 'PHARMACY' || bi.pharmacyItemId || bi.pharmacy_item_id)
        .forEach(bi => {
          const biBillingId = bi.billingId || bi.billing_id
          const billing = billingSource.find(b => b.id === biBillingId)
          if (!billing) return
          // Jangan hitung billing yang dibatalkan (Batal Periksa) sebagai pengeluaran stok aktif
          if ((billing.status || '').toUpperCase() === 'CANCELLED') return

          const itemId = bi.pharmacyItemId || bi.pharmacy_item_id || bi.itemId || bi.item_id
          const bNum = billing.billingNumber || billing.billing_number || '-'
          const key = `${bNum}_${itemId}`

          if (!processedKeys.has(key)) {
            processedKeys.add(key)
            const item = pharmacySource.find(p => p.id === itemId)
            const qty = Number(bi.quantity || 1)
            const unitPrice = Number(bi.unitPrice ?? bi.unit_price ?? bi.price ?? 0)
            const matchedBatch = (activeBatches || []).find(
              b => (b.itemId === itemId || b.item_id === itemId) && Number(b.unitCostPrice ?? b.unit_cost_price ?? 0) > 0
            )
            const batchHpp = Number(matchedBatch?.unitCostPrice ?? matchedBatch?.unit_cost_price ?? 0)
            const itemCost = batchHpp > 0
              ? batchHpp
              : Number(item?.purchasePrice || item?.purchase_price || item?.hpp || (unitPrice > 0 ? Math.round(unitPrice / 1.25) : 0))
            const isPaid = billing.status === 'PAID'

            list.push({
              id: bi.id,
              date: billing.visitDate || billing.visit_date || billing.createdAt || billing.created_at,
              referenceNumber: bNum,
              itemName: bi.itemName || bi.item_name || item?.itemName || item?.item_name || 'Obat / BHP Kasir',
              quantity: qty,
              unitCost: itemCost,
              totalValue: qty * itemCost,
              source: 'BILLING',
              patientName: billing.patientName || billing.patient_name || '-',
              isPaid,
              paymentStatus: isPaid ? 'LUNAS' : 'BELUM LUNAS'
            })
          }
        })
    }

    return list.sort((a, b) => new Date(b.date) - new Date(a.date))
  }, [stockLedger, billings, billingItems, activePharmacyItems])

  const addItem = () => {
    setItems(prev => [...prev, {
      id: uuidv4(),
      itemId: '',
      itemName: '',
      quantity: 1,
      unitCost: 0,
      totalCost: 0,
      unit: 'Unit',
      notes: ''
    }])
  }

  const removeItem = (id) => {
    setItems(prev => prev.filter(i => i.id !== id))
  }

  const evaluateItemForDate = (item, txDate) => {
    const targetItemId = item.itemId
    const reqQty = Math.max(1, parseInt(item.quantity) || 1)
    if (!targetItemId) return item

    const pharmacyItem = activePharmacyItems.find(p => p.id === targetItemId)
    if (!pharmacyItem) return item

    const defaultCost = Number(pharmacyItem.purchasePrice || pharmacyItem.purchase_price || pharmacyItem.hpp || 0)
    const itemBatches = activeBatches.filter(
      b => (b.itemId === targetItemId || b.item_id === targetItemId) && Number(b.quantityCurrent ?? b.quantity_current ?? 0) > 0
    )

    const {
      totalValuation,
      avgUnitCost,
      fifoBreakdown,
      eligibleStock,
      shortfall,
      excludedFutureStock
    } = calculateFifoValuation(itemBatches, reqQty, defaultCost, txDate, { allowFallback: false })

    return {
      ...item,
      itemName: pharmacyItem.itemName || pharmacyItem.item_name,
      unit: pharmacyItem.baseUnit || pharmacyItem.base_unit || 'Unit',
      quantity: reqQty,
      unitCost: avgUnitCost,
      totalCost: totalValuation,
      selectedBatches: fifoBreakdown,
      eligibleStock,
      shortfall,
      excludedFutureStock
    }
  }

  const handleOutflowDateChange = (newDate) => {
    setOutflowDate(newDate)
    setItems(prev => prev.map(it => (it.itemId ? evaluateItemForDate(it, newDate) : it)))
  }

  const updateItem = (id, field, value) => {
    setItems(prev => prev.map(item => {
      if (item.id !== id) return item

      const updated = { ...item, [field]: value }
      if (field === 'unitCost') {
        const cost = parseFloat(value) || 0
        updated.unitCost = cost
        updated.totalCost = (parseFloat(updated.quantity) || 0) * cost
        return updated
      }

      if (field === 'itemId' || field === 'quantity') {
        return evaluateItemForDate(updated, outflowDate)
      }

      return updated
    }))
  }

  const resetForm = () => {
    setOutflowDate(todayISO())
    setOutflowType('INTERNAL_USE')
    setDescription('')
    setItems([{
      id: uuidv4(),
      itemId: '',
      itemName: '',
      quantity: 1,
      unitCost: 0,
      totalCost: 0,
      unit: 'Unit',
      notes: ''
    }])
  }

  // ── Patient Medicine Outflow Helpers ─────────────────────────
  const patientBillingOptions = useMemo(() => {
    return (billings || [])
      .filter(b => {
        const s = (b.status || '').toUpperCase()
        const isUnpaid = s === 'UNPAID' || s === 'BELUM_LUNAS' || s === 'DRAFT' || s === 'PENDING'
        if (!isUnpaid) return false
        if (patientVisitFilterDate) {
          const vDate = b.visitDate || b.visit_date
          return vDate === patientVisitFilterDate
        }
        return true
      })
      .map(b => {
        const doc = (doctors || []).find(d => d.id === (b.doctorId || b.doctor_id))
        const docName = doc?.fullName || doc?.full_name || 'Dokter Pemeriksa'
        const pName = b.patientName || b.patient_name || 'Pasien'
        const bNum = b.billingNumber || b.billing_number || 'INV'
        const mrn = b.patientMRN || b.patientMrn || b.patient_mrn || '-'
        const date = fmtDate(b.visitDate || b.visit_date || b.createdAt || b.created_at)
        return {
          value: b.id,
          label: `${bNum} — ${pName} (RM: ${mrn}) | ${date} [BELUM LUNAS]`,
          billing: b,
          docName
        }
      })
  }, [billings, doctors, patientVisitFilterDate])

  const selectedBilling = useMemo(() => {
    if (!selectedBillingId) return null
    return (billings || []).find(b => b.id === selectedBillingId) || null
  }, [billings, selectedBillingId])

  const existingBillingMeds = useMemo(() => {
    if (!selectedBillingId) return []
    return (billingItems || []).filter(i => (i.billingId === selectedBillingId || i.billing_id === selectedBillingId) && (i.itemType === 'PHARMACY' || i.item_type === 'PHARMACY'))
  }, [billingItems, selectedBillingId])

  const resetPatientMedForm = () => {
    setEditingPatientOutflow(null)
    setSelectedBillingId('')
    setPatientVisitFilterDate('')
    setPatientMedDate(todayISO())
    setPatientMedItems([{
      id: uuidv4(),
      itemId: '',
      itemName: '',
      quantity: 1,
      sellPrice: 0,
      unitCost: 0,
      totalPrice: 0,
      totalCost: 0,
      unit: 'Unit',
      notes: ''
    }])
  }

  const handleOpenEditPatientMed = (outflow) => {
    const billingRecord = (billings || []).find(b => b.id === (outflow.billingId || outflow.billing_id) || (outflow.prescriptionNo && (b.billingNumber === outflow.prescriptionNo || b.billing_number === outflow.prescriptionNo)))
    if (billingRecord && (billingRecord.status === 'PAID' || billingRecord.status === 'LUNAS')) {
      toast.error('Tagihan pasien ini sudah LUNAS di kasir. Resep terkunci dan tidak dapat diedit.')
      return
    }

    setEditingPatientOutflow(outflow)
    setPatientMedDate(outflow.outflowDate || outflow.outflow_date || todayISO())
    const targetBillingId = billingRecord?.id || outflow.billingId || outflow.billing_id || ''
    setSelectedBillingId(targetBillingId)

    // Ambil item obat: prioritas dari billingItems (live di kasir) atau dari combinedItems
    const liveBillingMeds = (billingItems || []).filter(i => (i.billingId === targetBillingId || i.billing_id === targetBillingId) && (i.itemType === 'PHARMACY' || i.item_type === 'PHARMACY'))
    const sourceItems = liveBillingMeds.length > 0
      ? liveBillingMeds
      : ((Array.isArray(outflow.combinedItems) && outflow.combinedItems.length > 0) ? outflow.combinedItems : (itemsByOutflow[outflow.id] || []))

    if (sourceItems.length > 0) {
      setPatientMedItems(sourceItems.map(it => {
        const itId = it.pharmacyItemId || it.pharmacy_item_id || it.itemId || it.item_id
        const pItem = activePharmacyItems.find(p => p.id === itId)
        const q = Number(it.quantity || 1)
        const sp = Number(it.unitPrice ?? it.unit_price ?? it.sellingPrice ?? it.selling_price ?? it.sellPrice ?? (pItem?.sellingPrice || pItem?.selling_price || 0))
        const uc = Number(it.unitCost ?? it.unit_cost ?? (pItem?.purchasePrice || pItem?.hpp || 0))
        return {
          id: it.id || uuidv4(),
          itemId: itId,
          itemName: it.itemName || it.item_name || pItem?.itemName || 'Obat',
          quantity: q,
          sellPrice: sp,
          unitCost: uc,
          totalPrice: q * sp,
          totalCost: q * uc,
          unit: it.unit || pItem?.baseUnit || 'Unit',
          notes: it.notes || ''
        }
      }))
    } else {
      setPatientMedItems([{
        id: uuidv4(),
        itemId: '',
        itemName: '',
        quantity: 1,
        sellPrice: 0,
        unitCost: 0,
        totalPrice: 0,
        totalCost: 0,
        unit: 'Unit',
        notes: ''
      }])
    }

    setModal('patient_medicine')
  }

  const addPatientMedLine = () => {
    setPatientMedItems(prev => [
      ...prev,
      {
        id: uuidv4(),
        itemId: '',
        itemName: '',
        quantity: 1,
        sellPrice: 0,
        unitCost: 0,
        totalPrice: 0,
        totalCost: 0,
        unit: 'Unit',
        notes: ''
      }
    ])
  }

  const removePatientMedLine = (id) => {
    setPatientMedItems(prev => prev.filter(i => i.id !== id))
  }

  const updatePatientMedLine = (id, field, value) => {
    setPatientMedItems(prev => prev.map(item => {
      if (item.id !== id) return item
      const updated = { ...item, [field]: value }
      const targetItemId = field === 'itemId' ? value : updated.itemId
      const reqQty = field === 'quantity' ? Math.max(1, parseInt(value) || 1) : Math.max(1, parseInt(updated.quantity) || 1)

      if (targetItemId) {
        const pItem = activePharmacyItems.find(p => p.id === targetItemId)
        if (pItem) {
          updated.itemName = pItem.itemName || pItem.item_name
          updated.unit = pItem.baseUnit || pItem.base_unit || 'Unit'
          const purchaseCost = Number(pItem.purchasePrice || pItem.purchase_price || pItem.hpp || 0)
          const itemBatches = activeBatches.filter(b => (b.itemId === targetItemId || b.item_id === targetItemId) && Number(b.quantityCurrent ?? b.quantity_current ?? 0) > 0)
          const { totalValuation, avgUnitCost } = calculateFifoValuation(itemBatches, reqQty, purchaseCost, patientMedDate)

          // Direct selling price from pharmacy_items (sellingPrice or selling_price) or markup
          const foundSell = Number(pItem.sellingPrice || pItem.selling_price || pItem.salePrice || pItem.sale_price || 0)
          const baseSale = foundSell > 0 ? foundSell : (avgUnitCost > 0 ? Math.round(avgUnitCost * 1.25) : (purchaseCost > 0 ? Math.round(purchaseCost * 1.25) : 5000))

          if (field === 'itemId' || !updated.sellPrice || Number(updated.sellPrice) === 0) {
            updated.sellPrice = baseSale
          }
          updated.quantity = reqQty
          updated.unitCost = avgUnitCost
          updated.totalCost = totalValuation
          updated.totalPrice = reqQty * (Number(updated.sellPrice) || 0)
        }
      }

      if (field === 'sellPrice') {
        const prc = parseFloat(value) || 0
        updated.sellPrice = prc
        updated.totalPrice = (parseFloat(updated.quantity) || 0) * prc
      }

      if (field === 'quantity') {
        updated.quantity = reqQty
        updated.totalPrice = reqQty * (Number(updated.sellPrice) || 0)
      }

      return updated
    }))
  }

  const handleSavePatientMedicine = async () => {
    if (isSavingPatientMedRef.current || isSavingPatientMed) return

    if (!selectedBilling) {
      toast.error('Silakan pilih data billing pasien terlebih dahulu')
      return
    }

    const bStatus = (selectedBilling.status || '').toUpperCase()
    if (bStatus === 'PAID' || bStatus === 'LUNAS') {
      toast.error('Billing pasien ini sudah LUNAS. Obat tidak dapat dikeluarkan untuk transaksi yang sudah lunas.')
      return
    }

    const validItems = patientMedItems.filter(i => i.itemId && Number(i.quantity) > 0)
    if (validItems.length === 0) {
      toast.error('Minimal harus ada 1 obat valid dengan kuantitas > 0')
      return
    }

    // Check stock
    for (const item of validItems) {
      const avail = getItemStock(item.itemId)
      if (avail === 0) {
        toast.error(`Stok "${item.itemName}" kosong (0 unit). Tidak dapat mengeluarkan obat ini.`)
        return
      }
      if (item.quantity > avail) {
        toast.error(`Stok "${item.itemName}" tidak mencukupi (Tersedia: ${avail}, Diminta: ${item.quantity}).`)
        return
      }
    }

    isSavingPatientMedRef.current = true
    setIsSavingPatientMed(true)
    const isEditing = !!editingPatientOutflow
    const visitDateVal = patientMedDate || selectedBilling.visitDate || selectedBilling.visit_date || todayISO()
    const transactionIso = visitDateVal.includes('T') ? visitDateVal : `${visitDateVal}T12:00:00.000Z`
    const now = new Date().toISOString()
    const billingNum = selectedBilling.billingNumber || selectedBilling.billing_number || 'INV'
    const patientDisplay = selectedBilling.patientName || selectedBilling.patient_name || 'Pasien'
    const outflowId = isEditing ? (editingPatientOutflow.id || uuidv4()) : uuidv4()
    const outNum = isEditing ? (editingPatientOutflow.outflowNumber || editingPatientOutflow.outflow_number) : `OUT-MED/${new Date().getFullYear()}${String(new Date().getMonth() + 1).padStart(2, '0')}/${Math.floor(10000 + Math.random() * 90000)}`

    try {
      let totalHpp = 0
      const newBillingItems = []
      const newOutflowItems = []

      // Sesuai prinsip akrual & SOP farmasi:
      // Stok obat fisik HANYA keluar resmi saat pasien melakukan pembayaran lunas di Kasir (/billing).
      // Pada saat input / revisi di /stock-outflow sebelum bayar, data disinkronkan ke resep billing kasir
      // tanpa memotong kartu stok berulang kali atau melakukan restok ganda.
      if (isEditing) {
        if (Array.isArray(editingPatientOutflow.allOutflowIds) && editingPatientOutflow.allOutflowIds.length > 0) {
          await supabase.from('stock_outflow_items').delete().in('outflow_id', editingPatientOutflow.allOutflowIds)
          const extraIds = editingPatientOutflow.allOutflowIds.filter(id => id !== outflowId)
          if (extraIds.length > 0) {
            await supabase.from('stock_outflow_entries').delete().in('id', extraIds)
          }
        } else {
          await supabase.from('stock_outflow_items').delete().eq('outflow_id', outflowId)
        }
        await supabase.from('billing_items').delete().eq('billing_id', selectedBilling.id).eq('item_type', 'PHARMACY')
      }

      for (const item of validItems) {
        const itemBatches = activeBatches.filter(b => (b.itemId === item.itemId || b.item_id === item.itemId) && Number(b.quantityCurrent ?? b.quantity_current ?? 0) > 0)
        const pItem = activePharmacyItems.find(p => p.id === item.itemId)
        const purchaseCost = Number(pItem?.purchasePrice || pItem?.purchase_price || pItem?.hpp || 0)

        // Hitung estimasi HPP FIFO secara kronologis per tanggal keluar obat
        const { totalValuation, avgUnitCost } = calculateFifoValuation(itemBatches, item.quantity, purchaseCost, visitDateVal)
        totalHpp += totalValuation

        // Billing Item row (disinkronkan ke kasir)
        const lineTotal = Number(item.quantity) * Number(item.sellPrice || 0)
        newBillingItems.push({
          id: uuidv4(),
          billingId: selectedBilling.id,
          itemType: 'PHARMACY',
          pharmacyItemId: item.itemId,
          serviceTariffId: null,
          itemId: item.itemId,
          itemName: item.itemName,
          quantity: Number(item.quantity),
          unitPrice: Number(item.sellPrice || 0),
          totalPrice: lineTotal,
          discountPct: 0
        })

        // Outflow entry item (arsip rincian pengeluaran resep)
        newOutflowItems.push({
          id: uuidv4(),
          outflowId,
          itemId: item.itemId,
          itemName: item.itemName,
          quantity: Number(item.quantity),
          unitCost: avgUnitCost,
          totalCost: totalValuation,
          sellingPrice: Number(item.sellPrice || 0),
          subtotalSale: Number(item.totalPrice || (Number(item.quantity) * Number(item.sellPrice || 0))),
          unit: item.unit || 'Unit',
          notes: `Obat Pasien: ${patientDisplay} (${billingNum})`
        })
      }

      // 1. Insert billing items to database
      await insertBillingItems(newBillingItems)

      // 2. Create or Update stock outflow entry for pharmacy audit history (saved to Supabase database)
      const totalSellingVal = newBillingItems.reduce((sum, it) => sum + (it.totalPrice || 0), 0)
      const docName = patientBillingOptions.find(o => o.value === selectedBillingId)?.docName || selectedBilling.doctorName || selectedBilling.doctor_name || '-'

      if (isEditing) {
        await updateStockOutflow(outflowId, {
          outflowDate: visitDateVal,
          totalValue: totalHpp,
          totalSelling: totalSellingVal,
          updatedAt: now,
        })
      } else {
        await insertStockOutflow({
          id: outflowId,
          branchId: effectiveBranchId,
          outflowNumber: outNum,
          outflowDate: visitDateVal,
          outflowType: 'PATIENT_MEDICINE',
          description: `Pengeluaran Obat Pasien: ${patientDisplay} (No. Billing: ${billingNum})`,
          totalValue: totalHpp,
          totalSelling: totalSellingVal,
          patientId: selectedBilling.patientId || selectedBilling.patient_id || null,
          patientName: patientDisplay,
          prescriptionNo: billingNum,
          billingId: selectedBilling.id,
          doctorName: docName,
          status: 'POSTED',
          journalEntryId: null,
          createdBy: 'Farmasi/Apotek',
          createdAt: transactionIso,
          updatedAt: now,
        })
      }
      await insertStockOutflowItems(newOutflowItems)

      // 4. Update patient_billings totals in database (hitung ulang dari seluruh item PHARMACY pada billing ini)
      const { data: allPharmBillingItems } = await supabase
        .from('billing_items')
        .select('total_price')
        .eq('billing_id', selectedBilling.id)
        .eq('item_type', 'PHARMACY')

      const updatedPharmSubtotal = (allPharmBillingItems && allPharmBillingItems.length > 0)
        ? allPharmBillingItems.reduce((sum, it) => sum + (Number(it.total_price) || 0), 0)
        : newBillingItems.reduce((sum, it) => sum + (it.totalPrice || 0), 0)
      const currentDoctorSvc = Number(selectedBilling.subtotalDoctorServices || selectedBilling.subtotal_doctor_services || 0)
      const currentLab = Number(selectedBilling.subtotalLab || selectedBilling.subtotal_lab || 0)
      const currentSvcSubtotal = Number(selectedBilling.subtotalServices || selectedBilling.subtotal_services || (currentDoctorSvc + currentLab))
      const currentDiscount = Number(selectedBilling.discountAmount || selectedBilling.discount_amount || 0)

      // PPN 11% is strictly applied on pharmacy items
      const updatedPpn = Math.round(updatedPharmSubtotal * 0.11)
      const updatedGrandTotal = Math.max(0, currentSvcSubtotal + updatedPharmSubtotal + updatedPpn - currentDiscount)

      const payMethod = selectedBilling.paymentMethod || selectedBilling.payment_method || 'TUNAI'
      let patientPortion = updatedGrandTotal
      let insurancePortion = 0
      if (payMethod === 'BPJS') {
        insurancePortion = Math.round(updatedGrandTotal * 0.8)
        patientPortion = updatedGrandTotal - insurancePortion
      } else if (payMethod === 'ASURANSI') {
        insurancePortion = updatedGrandTotal
        patientPortion = 0
      }

      await updateBilling(selectedBilling.id, {
        subtotal_pharmacy: updatedPharmSubtotal,
        ppn_amount: updatedPpn,
        grand_total: updatedGrandTotal,
        patient_portion: patientPortion,
        insurance_portion: insurancePortion,
        updated_at: now
      })

      // 5. Refresh full store state across all components in real time!
      await refreshAll()

      toast.success(isEditing 
        ? `Resep obat pasien ${patientDisplay} berhasil diperbarui per tanggal ${fmtDate(visitDateVal)} dan disinkronkan ke Kasir!`
        : `Resep obat ${patientDisplay} berhasil disimpan per tanggal ${fmtDate(visitDateVal)} dan terhubung ke Kasir. Mutasi kartu stok akan tercatat keluar saat pembayaran lunas di kasir.`
      )
      setModal(null)
      setActiveViewTab('PATIENT_MEDICINE')
      resetPatientMedForm()
    } catch (err) {
      console.error('[handleSavePatientMedicine] Error:', err)
      toast.error(`Gagal menyimpan pengeluaran obat: ${err.message}`)
    } finally {
      isSavingPatientMedRef.current = false
      setIsSavingPatientMed(false)
    }
  }

  // ── Handler Pembatalan / Penghapusan Pengeluaran Obat Pasien ──
  const handleCancelPatientOutflow = async (outflow) => {
    if (!outflow) return
    const billingRecord = (billings || []).find(
      b =>
        b.id === (outflow.billingId || outflow.billing_id) ||
        (outflow.prescriptionNo && outflow.prescriptionNo !== '—' && (b.billingNumber === outflow.prescriptionNo || b.billing_number === outflow.prescriptionNo))
    )
    const billingStatus = (billingRecord?.status || '').toUpperCase()
    if (billingRecord && (billingStatus === 'PAID' || billingStatus === 'LUNAS')) {
      toast.error('Pengeluaran obat tidak dapat dibatalkan karena billing pasien sudah berstatus LUNAS di kasir.')
      return
    }

    const targetOutflowIds = (Array.isArray(outflow.allOutflowIds) && outflow.allOutflowIds.length > 0)
      ? outflow.allOutflowIds
      : [outflow.id].filter(Boolean)
    const targetOutflowNumbers = (Array.isArray(outflow.allOutflowNumbers) && outflow.allOutflowNumbers.length > 0)
      ? outflow.allOutflowNumbers.filter(Boolean)
      : [outflow.outflowNumber || outflow.outflow_number].filter(Boolean)
    const outNum = targetOutflowNumbers.join(', ') || outflow.outflowNumber || outflow.outflow_number || 'Pengeluaran Obat'

    if (!window.confirm(`Yakin ingin membatalkan dan menghapus pengeluaran obat ${outNum}? Item obat akan dihapus dari pengeluaran stok dan tagihan kasir.`)) {
      return
    }

    try {
      const nowIso = new Date().toISOString()

      // 1. Rollback kartu stok & batch fisik jika ada mutasi legacy yang sempat tercatat sebelum billing lunas
      const ledgerQueries = []
      if (targetOutflowIds.length > 0) {
        ledgerQueries.push(
          supabase
            .from('stock_ledger_cards')
            .select('id, batch_id, quantity_out')
            .in('reference_id', targetOutflowIds)
            .gt('quantity_out', 0)
        )
      }
      if (targetOutflowNumbers.length > 0) {
        ledgerQueries.push(
          supabase
            .from('stock_ledger_cards')
            .select('id, batch_id, quantity_out')
            .in('reference_number', targetOutflowNumbers)
            .gt('quantity_out', 0)
        )
      }
      const ledgerResults = await Promise.all(ledgerQueries)
      const legacyLedgerMap = new Map()
      for (const res of ledgerResults) {
        for (const row of (res.data || [])) {
          legacyLedgerMap.set(row.id, row)
        }
      }
      if (legacyLedgerMap.size > 0) {
        const restoreByBatch = {}
        const ledgerIdsToDelete = []
        for (const row of legacyLedgerMap.values()) {
          ledgerIdsToDelete.push(row.id)
          if (row.batch_id) {
            restoreByBatch[row.batch_id] = (restoreByBatch[row.batch_id] || 0) + Number(row.quantity_out || 0)
          }
        }
        for (const [batchId, restoreQty] of Object.entries(restoreByBatch)) {
          if (restoreQty <= 0) continue
          const { data: batchRow } = await supabase
            .from('inventory_batches')
            .select('quantity_current')
            .eq('id', batchId)
            .single()
          if (batchRow) {
            await updateBatchQty(batchId, Number(batchRow.quantity_current || 0) + restoreQty)
          }
        }
        await supabase.from('stock_ledger_cards').delete().in('id', ledgerIdsToDelete)
      }

      // 2. Hapus rincian item & header pengeluaran obat pasien dari database
      const { error: delItemsErr } = await supabase
        .from('stock_outflow_items')
        .delete()
        .in('outflow_id', targetOutflowIds)
      if (delItemsErr) throw delItemsErr

      const { error: delEntriesErr } = await supabase
        .from('stock_outflow_entries')
        .delete()
        .in('id', targetOutflowIds)
      if (delEntriesErr) throw delEntriesErr

      // 3. Hapus item obat dari billing kasir & hitung ulang total tagihan jika billing ada
      const targetBillingId = billingRecord?.id || outflow.billingId || outflow.billing_id
      if (targetBillingId) {
        const { error: delBillingItemsErr } = await supabase
          .from('billing_items')
          .delete()
          .eq('billing_id', targetBillingId)
          .eq('item_type', 'PHARMACY')
        if (delBillingItemsErr) throw delBillingItemsErr

        // Recalculate billing totals
        const { data: remainingItems, error: remErr } = await supabase
          .from('billing_items')
          .select('*')
          .eq('billing_id', targetBillingId)
        if (remErr) throw remErr

        const newItems = remainingItems || []
        const svcSub = newItems
          .filter(i => i.item_type !== 'PHARMACY')
          .reduce((s, i) => s + (Number(i.total_price || 0)), 0)
        const curDiscount = Number(billingRecord?.discountAmount || billingRecord?.discount_amount || 0)
        const newGrandTotal = Math.max(0, svcSub - curDiscount)

        let pPortion = newGrandTotal
        let insPortion = 0
        const payMethod = billingRecord?.paymentMethod || billingRecord?.payment_method || 'TUNAI'
        if (payMethod === 'BPJS') {
          insPortion = Math.round(newGrandTotal * 0.8)
          pPortion = newGrandTotal - insPortion
        } else if (payMethod === 'ASURANSI') {
          insPortion = newGrandTotal
          pPortion = 0
        }

        await updateBilling(targetBillingId, {
          subtotal_pharmacy: 0,
          ppn_amount: 0,
          grand_total: newGrandTotal,
          patient_portion: pPortion,
          insurance_portion: insPortion,
          updated_at: nowIso
        })
      }

      await refreshAll()
      toast.success(`Pengeluaran obat ${outNum} berhasil dibatalkan dan dihapus. Tagihan kasir telah diperbarui.`)
      if (modal === 'view') {
        setModal(null)
        setSelected(null)
      }
    } catch (err) {
      console.error('[handleCancelPatientOutflow] Error:', err)
      toast.error(`Gagal membatalkan pengeluaran: ${err.message}`)
    }
  }

  // Direct database saving with FEFO physical stock depletion + FIFO accounting valuation
  const handleSave = async () => {
    if (isSavingRef.current || isSaving) return

    if (!description.trim()) {
      toast.error('Deskripsi wajib diisi')
      return
    }

    const validItems = items.filter(i => i.itemId && Number(i.quantity) > 0)
    if (validItems.length === 0) {
      toast.error('Minimal harus ada 1 item valid')
      return
    }

    // Validasi stok secara kronologis: hanya batch yang sudah masuk pada atau sebelum outflowDate yang boleh dipakai
    for (const item of validItems) {
      const { eligibleStock, totalStock, excludedFutureStock } = getItemStockAsOfDate(item.itemId, outflowDate)
      if (eligibleStock <= 0) {
        if (excludedFutureStock > 0) {
          toast.error(
            `Stok "${item.itemName}" pada tanggal ${fmtDate(outflowDate)} adalah 0 unit (${fmtNum(excludedFutureStock)} unit lainnya berasal dari pembelian setelah tanggal transaksi). Tidak dapat mengambil batch masa depan.`
          )
        } else {
          toast.error(`Stok "${item.itemName}" kosong (0 unit). Tidak dapat mengeluarkan barang ini.`)
        }
        return
      }
      if (Number(item.quantity) > eligibleStock) {
        if (excludedFutureStock > 0) {
          toast.error(
            `Stok "${item.itemName}" pada tanggal ${fmtDate(outflowDate)} hanya ${fmtNum(eligibleStock)} unit (Diminta: ${item.quantity}). Terdapat ${fmtNum(excludedFutureStock)} unit dari pembelian setelah ${fmtDate(outflowDate)} yang tidak boleh dipakai untuk transaksi lebih awal.`
          )
        } else {
          toast.error(`Stok "${item.itemName}" pada tanggal ${fmtDate(outflowDate)} tidak mencukupi. Tersedia: ${fmtNum(eligibleStock)}, Diminta: ${item.quantity}`)
        }
        return
      }
    }

    // Calculate total value using Chronological FEFO/FIFO valuation (strictly batchDate <= outflowDate)
    let totalVal = 0
    const processedItems = validItems.map(item => {
      const pharmacyItem = activePharmacyItems.find(p => p.id === item.itemId)
      const defaultCost = Number(pharmacyItem?.purchasePrice || pharmacyItem?.purchase_price || pharmacyItem?.hpp || item.unitCost || 0)
      const itemBatches = activeBatches.filter(b => (b.itemId === item.itemId || b.item_id === item.itemId) && Number(b.quantityCurrent ?? b.quantity_current ?? 0) > 0)

      const { totalValuation, avgUnitCost, fifoBreakdown, isInsufficientStock } = calculateFifoValuation(
        itemBatches,
        item.quantity,
        defaultCost,
        outflowDate,
        { allowFallback: false }
      )
      if (isInsufficientStock) {
        throw new Error(`Stok kronologis tidak mencukupi untuk "${item.itemName}" per tanggal ${fmtDate(outflowDate)}.`)
      }
      totalVal += totalValuation

      return {
        ...item,
        unitCost: avgUnitCost,
        totalCost: totalValuation,
        fifoBreakdown
      }
    })

    const now = new Date().toISOString()
    const timePart = now.split('T')[1] || '12:00:00.000Z'
    const transactionIso = outflowDate ? (outflowDate.includes('T') ? outflowDate : `${outflowDate}T${timePart}`) : now
    const outflowId = uuidv4()
    const journalId = uuidv4()

    isSavingRef.current = true
    setIsSaving(true)

    try {
      const outflowEntry = {
        id: outflowId,
        branchId: effectiveBranchId,
        outflowNumber,
        outflowDate,
        outflowType,
        description,
        totalValue: totalVal,
        status: 'POSTED',
        journalEntryId: journalId,
        createdBy: 'System',
        createdAt: transactionIso,
        updatedAt: now,
      }

      const outflowItemsList = processedItems.map(item => ({
        id: uuidv4(),
        outflowId,
        itemId: item.itemId,
        itemName: item.itemName,
        quantity: Number(item.quantity || 1),
        unitCost: Number(item.unitCost || 0),
        totalCost: Number(item.totalCost || 0),
        notes: item.notes || '',
      }))

      // Journal entry creation using dynamic account mapping
      const OUTFLOW_EXPENSE_MAP = {
        INTERNAL_USE: getAccountCode('outflow_internal', appSettings, '6-18-001'),
        SAMPLE: getAccountCode('outflow_sample', appSettings, '6-17-001'),
        DONATION: getAccountCode('outflow_donation', appSettings, '6-91-002'),
        WASTE: getAccountCode('outflow_waste', appSettings, '6-18-001'),
        OTHER: getAccountCode('outflow_other', appSettings, '6-18-006'),
      }
      const isPatientMedManual = outflowType === 'PATIENT_MEDICINE'
      const targetExpenseAccount = OUTFLOW_EXPENSE_MAP[outflowType] || getAccountCode('outflow_internal', appSettings, '6-18-001')
      const entryNumber = `${isPatientMedManual ? 'HPP' : 'OUT'}/${new Date().getFullYear()}${String(new Date().getMonth() + 1).padStart(2, '0')}/${Math.floor(10000 + Math.random() * 90000)}`

      const debitAccounts = {}
      const inventoryCredits = {}
      processedItems.forEach(item => {
        const pharmacyItem = activePharmacyItems.find(p => p.id === item.itemId)
        const isBHP = pharmacyItem?.category === 'BHP' || pharmacyItem?.category === 'PEMAKAIAN BHP' || (pharmacyItem?.itemCode || pharmacyItem?.item_code || '').startsWith('BHP-')
        const isOTC = (pharmacyItem?.category || pharmacyItem?.itemCategory || '').toUpperCase().includes('OTC') || (pharmacyItem?.category || pharmacyItem?.itemCategory || '').toUpperCase().includes('GENERIK') || (pharmacyItem?.category || pharmacyItem?.itemCategory || '').toUpperCase().includes('BEBAS')
        const defaultInv = isBHP ? getAccountCode('inv_bhp', appSettings, '1-13-003') : (isOTC ? getAccountCode('inv_otc', appSettings, '1-13-002') : getAccountCode('inv_ethical', appSettings, '1-13-001'))
        const itemInv = pharmacyItem?.coaInventoryCode || pharmacyItem?.coa_inventory_code
        const invAccCode = (itemInv && !['1-13-001', '1-13-002', '1-13-003'].includes(itemInv)) ? itemInv : defaultInv
        const itemVal = Number(item.totalCost || 0)
        if (itemVal > 0) {
          inventoryCredits[invAccCode] = (inventoryCredits[invAccCode] || 0) + itemVal

          if (isPatientMedManual) {
            const defaultCogs = isBHP ? getAccountCode('cogs_bhp', appSettings, '5-11-003') : (isOTC ? getAccountCode('cogs_otc', appSettings, '5-11-002') : getAccountCode('cogs_ethical', appSettings, '5-11-001'))
            const itemCogs = pharmacyItem?.coaCogsCode || pharmacyItem?.coaCOGSCode || pharmacyItem?.coa_cogs_code
            const cogsAccCode = (itemCogs && !['5-11-001', '5-11-002', '5-11-003'].includes(itemCogs)) ? itemCogs : defaultCogs
            debitAccounts[cogsAccCode] = (debitAccounts[cogsAccCode] || 0) + itemVal
          } else {
            debitAccounts[targetExpenseAccount] = (debitAccounts[targetExpenseAccount] || 0) + itemVal
          }
        }
      })

      const journalItemsList = []
      Object.entries(debitAccounts).forEach(([accCode, val]) => {
        if (val > 0) {
          journalItemsList.push({
            id: uuidv4(),
            journalEntryId: journalId,
            accountCode: accCode,
            description: isPatientMedManual
              ? `HPP Penjualan Obat — ${outflowNumber}`
              : `Beban Pengeluaran Stok ${outflowType} — ${outflowNumber}`,
            debit: val,
            credit: 0
          })
        }
      })

      Object.entries(inventoryCredits).forEach(([accCode, val]) => {
        if (val > 0) {
          journalItemsList.push({
            id: uuidv4(),
            journalEntryId: journalId,
            accountCode: accCode,
            description: `Pengurangan Persediaan — ${outflowNumber}`,
            debit: 0,
            credit: val
          })
        }
      })

      const journalHeader = {
        id: journalId,
        branchId: effectiveBranchId,
        entryNumber,
        transactionDate: outflowDate,
        description: `Pengeluaran Stok ${outflowType} — ${description}`,
        entryType: 'STOCK_OUTFLOW',
        status: 'POSTED',
        totalDebit: totalVal,
        totalCredit: totalVal,
        createdBy: 'System',
        postedBy: 'System',
        postedAt: now,
        createdAt: now,
        updatedAt: now,
      }

      // Persist parent records FIRST (Strict Foreign Key Dependency Order & prevent orphan ledger rows on conflict)
      await upsertJournalEntry(journalHeader)
      await insertJournalItems(journalItemsList)
      await insertStockOutflow(outflowEntry)
      await insertStockOutflowItems(outflowItemsList)

      // 1. FEFO Physical Stock Depletion
      // 2. FIFO Stock Ledger Entry Logging (only runs after outflow header succeeds)
      const ledgerEntries = []

      for (const item of processedItems) {
        const itemBatches = activeBatches.filter(b => (b.itemId === item.itemId || b.item_id === item.itemId) && Number(b.quantityCurrent ?? b.quantity_current ?? 0) > 0)

        // Physical Depletion via Chronological FEFO (batchDate <= outflowDate, then earliest expiry date)
        const physicalUpdates = depleteFefoPhysicalStock(itemBatches, item.quantity, outflowDate)
        for (const update of physicalUpdates) {
          if (update.batchId) {
            await updateBatchQty(update.batchId, update.newQtyCurrent)
          }
        }

        // Ledger logging using chronological batch breakdown
        let currentItemBalance = getItemStock(item.itemId)
        for (const fifoPart of item.fifoBreakdown) {
          currentItemBalance -= fifoPart.qty
          const expNote = fifoPart.expiryDate ? ` | ED: ${fmtDate(fifoPart.expiryDate)}` : ''
          ledgerEntries.push({
            id: uuidv4(),
            batchId: fifoPart.batchId,
            itemId: item.itemId,
            transactionType: 'OUTFLOW',
            referenceId: outflowId,
            referenceNumber: outflowNumber,
            quantityIn: 0,
            quantityOut: fifoPart.qty,
            balanceAfter: Math.max(0, currentItemBalance),
            unitCost: Number(fifoPart.unitCost || 0),
            totalValue: Number(fifoPart.totalCost || 0),
            notes: `Pengeluaran ${outflowType} (${outflowNumber}) — Batch: ${fifoPart.batchNumber || '-'}${expNote} [Kronologis FEFO]`,
            loggedAt: transactionIso,
          })
        }
      }

      if (ledgerEntries.length > 0) {
        await insertStockLedger(ledgerEntries)
      }

      toast.success('Pengeluaran stok berhasil disimpan ke database Supabase!')
      setModal(null)
      resetForm()

      // Reload live DB data to update UI instantly
      await refreshAll()
    } catch (err) {
      console.error('[StockOutflow handleSave Error]', err)
      toast.error(err.message || 'Gagal menyimpan pengeluaran stok')
    } finally {
      isSavingRef.current = false
      setIsSaving(false)
    }
  }

  const itemsByOutflow = useMemo(() => {
    const map = {}
    ;(outflowItems || []).forEach(it => {
      const oId = it.outflowId || it.outflow_id
      if (!map[oId]) map[oId] = []
      map[oId].push(it)
    })
    return map
  }, [outflowItems])

  // Konsolidasi pengeluaran obat pasien per invoice/billing (seperti kasus pasien 'Yanti' yang memiliki beberapa batch inputan)
  const consolidatedPatientMedOutflows = useMemo(() => {
    const list = (outflows || []).filter(o => o.outflowType === 'PATIENT_MEDICINE' || (o.description || '').toLowerCase().includes('obat pasien'))
    const groupMap = new Map()

    list.forEach(o => {
      const bRef = o.prescriptionNo || (o.description?.match(/No\. Billing:\s*([^)]+)/)?.[1]?.trim()) || ''
      const baseKey = o.billingId || o.billing_id || bRef || `${o.patientName || 'UMUM'}_${(o.outflowDate || '').split('T')[0]}`
      const billKey = o.status === 'CANCELLED' ? `CANCELLED_${o.id}` : baseKey

      if (!groupMap.has(billKey)) {
        groupMap.set(billKey, {
          ...o,
          id: o.id,
          allOutflowIds: [o.id],
          outflowNumber: o.outflowNumber,
          allOutflowNumbers: [o.outflowNumber],
          prescriptionNo: bRef || o.prescriptionNo || '—',
          patientName: o.patientName || (o.description?.match(/Pasien:\s*([^(]+)/)?.[1]?.trim()) || 'Pasien Umum',
          doctorName: o.doctorName || '-',
          outflowDate: o.outflowDate || o.createdAt,
          createdAt: o.createdAt || o.outflowDate,
          totalValue: Number(o.totalValue || 0),
          totalSelling: Number(o.totalSelling || 0),
          billingId: o.billingId || o.billing_id,
          combinedItems: [...(itemsByOutflow[o.id] || [])]
        })
      } else {
        const existing = groupMap.get(billKey)
        existing.allOutflowIds.push(o.id)
        if (!existing.allOutflowNumbers.includes(o.outflowNumber)) {
          existing.allOutflowNumbers.push(o.outflowNumber)
        }
        existing.totalValue += Number(o.totalValue || 0)
        existing.totalSelling += Number(o.totalSelling || 0)
        const moreItems = itemsByOutflow[o.id] || []
        moreItems.forEach(mi => {
          const mItemId = mi.itemId || mi.item_id
          const existItem = existing.combinedItems.find(ci => (ci.itemId || ci.item_id) === mItemId)
          if (existItem) {
            existItem.quantity = Number(existItem.quantity || 0) + Number(mi.quantity || 0)
            existItem.totalCost = Number(existItem.totalCost || 0) + Number(mi.totalCost || 0)
            existItem.subtotalSale = Number(existItem.subtotalSale || 0) + Number(mi.subtotalSale || 0)
          } else {
            existing.combinedItems.push({ ...mi })
          }
        })
      }
    })

    return Array.from(groupMap.values())
  }, [outflows, itemsByOutflow])

  const patientMedOutflows = consolidatedPatientMedOutflows

  // Daftar pengeluaran obat pasien yang dibatalkan dari kasir (Batal Periksa)
  const cancelledPatientOutflows = useMemo(() => {
    return consolidatedPatientMedOutflows
      .filter(o => {
        if ((o.status || '').toUpperCase() === 'CANCELLED') return true
        const linkedB = (billings || []).find(
          b =>
            b.id === (o.billingId || o.billing_id) ||
            (o.prescriptionNo && o.prescriptionNo !== '—' && (b.billingNumber === o.prescriptionNo || b.billing_number === o.prescriptionNo))
        )
        return Boolean(linkedB && (linkedB.status || '').toUpperCase() === 'CANCELLED')
      })
      .map(o => {
        const linkedB = (billings || []).find(
          b =>
            b.id === (o.billingId || o.billing_id) ||
            (o.prescriptionNo && o.prescriptionNo !== '—' && (b.billingNumber === o.prescriptionNo || b.billing_number === o.prescriptionNo))
        )
        const curItems = (Array.isArray(o.combinedItems) && o.combinedItems.length > 0) ? o.combinedItems : (itemsByOutflow[o.id] || [])
        return {
          ...o,
          status: 'CANCELLED',
          patientMRN: linkedB?.patientMRN || linkedB?.patientMrn || linkedB?.patient_mrn || '—',
          billingNumber: linkedB?.billingNumber || linkedB?.billing_number || o.prescriptionNo || '—',
          doctorName: o.doctorName && o.doctorName !== '-' ? o.doctorName : (linkedB?.doctorName || linkedB?.doctor_name || '—'),
          items: curItems,
        }
      })
      .sort((a, b) => new Date(b.outflowDate || b.createdAt || 0) - new Date(a.outflowDate || a.createdAt || 0))
  }, [consolidatedPatientMedOutflows, billings, itemsByOutflow])

  const filteredCancelledMedOutflows = useMemo(() => {
    let list = cancelledPatientOutflows
    if (cancelMedFilterType === 'DAILY') {
      if (cancelMedStartDate && cancelMedEndDate) {
        list = list.filter(o => {
          const d = (o.outflowDate || o.createdAt || '').split('T')[0]
          return d >= cancelMedStartDate && d <= cancelMedEndDate
        })
      } else if (cancelMedStartDate) {
        list = list.filter(o => (o.outflowDate || o.createdAt || '').split('T')[0] >= cancelMedStartDate)
      } else if (cancelMedEndDate) {
        list = list.filter(o => (o.outflowDate || o.createdAt || '').split('T')[0] <= cancelMedEndDate)
      }
    } else if (cancelMedFilterType === 'MONTHLY') {
      list = list.filter(o => {
        const d = new Date(o.outflowDate || o.createdAt)
        return d.getFullYear() === Number(cancelMedYear) && (d.getMonth() + 1) === Number(cancelMedMonth)
      })
    } else if (cancelMedFilterType === 'YEARLY') {
      list = list.filter(o => new Date(o.outflowDate || o.createdAt).getFullYear() === Number(cancelMedYear))
    }
    return list
  }, [cancelledPatientOutflows, cancelMedFilterType, cancelMedStartDate, cancelMedEndDate, cancelMedMonth, cancelMedYear])

  const cancelMedPeriodLabel = useMemo(() => {
    const MONTHS_ID = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember']
    if (cancelMedFilterType === 'DAILY') {
      return cancelMedStartDate === cancelMedEndDate ? fmtDate(cancelMedStartDate) : `${fmtDate(cancelMedStartDate)} s/d ${fmtDate(cancelMedEndDate)}`
    }
    if (cancelMedFilterType === 'MONTHLY') return `${MONTHS_ID[Number(cancelMedMonth) - 1] || cancelMedMonth} ${cancelMedYear}`
    if (cancelMedFilterType === 'YEARLY') return `Tahun ${cancelMedYear}`
    return 'Semua Periode'
  }, [cancelMedFilterType, cancelMedStartDate, cancelMedEndDate, cancelMedMonth, cancelMedYear])

  const internalOutflows = useMemo(() => {
    return (outflows || []).filter(o => o.outflowType !== 'PATIENT_MEDICINE' && !(o.description || '').toLowerCase().includes('obat pasien'))
  }, [outflows])

  // Helper menentukan status efektif transaksi pengeluaran (mempertimbangkan status billing kasir untuk Obat Pasien)
  const resolveOutflowMeta = (o) => {
    const isMed = o.outflowType === 'PATIENT_MEDICINE' || (o.description || '').toLowerCase().includes('obat pasien')
    const linkedBilling = isMed
      ? (billings || []).find(
          b =>
            b.id === (o.billingId || o.billing_id) ||
            (o.prescriptionNo && o.prescriptionNo !== '—' && (b.billingNumber === o.prescriptionNo || b.billing_number === o.prescriptionNo))
        )
      : null
    const isCancelled = (o.status || '').toUpperCase() === 'CANCELLED' || Boolean(linkedBilling && (linkedBilling.status || '').toUpperCase() === 'CANCELLED')
    const isPaid = isMed
      ? Boolean(linkedBilling && ['PAID', 'LUNAS'].includes((linkedBilling.status || '').toUpperCase()))
      : (o.status === 'POSTED')
    const curItems = (Array.isArray(o.combinedItems) && o.combinedItems.length > 0) ? o.combinedItems : (itemsByOutflow[o.id] || [])
    const computedSelling = isMed
      ? Number(o.totalSelling || o.total_selling || curItems.reduce((s, it) => s + Number(it.subtotalSale || it.subtotal_sale || (Number(it.quantity) * Number(it.sellingPrice || it.selling_price || 0))), 0) || 0)
      : 0

    let effectiveStatusKey = o.status || 'POSTED'
    let statusLabel = o.status || 'POSTED'
    if (isCancelled) {
      effectiveStatusKey = 'CANCELLED'
      statusLabel = isMed ? 'BATAL PERIKSA' : 'CANCELLED'
    } else if (isMed) {
      effectiveStatusKey = isPaid ? 'LUNAS' : 'BELUM_LUNAS'
      statusLabel = isPaid ? 'LUNAS' : 'BELUM LUNAS'
    } else if (o.status === 'POSTED') {
      statusLabel = 'POSTED'
    } else if (o.status === 'DRAFT') {
      statusLabel = 'DRAFT'
    }

    const typeLabel = isMed
      ? 'Obat Pasien'
      : (OUTFLOW_TYPES.find(t => t.value === o.outflowType)?.label || o.outflowType || 'Lainnya')

    const subject = isMed
      ? (o.patientName || (o.description?.match(/Pasien:\s*([^(]+)/)?.[1]?.trim()) || 'Pasien Umum')
      : (o.description || 'Pemakaian Internal Klinik')

    const referenceNo = isMed
      ? (linkedBilling?.billingNumber || linkedBilling?.billing_number || o.prescriptionNo || '—')
      : (o.outflowNumber || '—')

    return {
      isMed,
      linkedBilling,
      isCancelled,
      isPaid,
      curItems,
      computedSelling,
      effectiveStatusKey,
      statusLabel,
      typeLabel,
      subject,
      referenceNo,
    }
  }

  const normalizeOutflowForExport = (o) => {
    const meta = resolveOutflowMeta(o)
    return {
      ...o,
      outflowNumber: o.outflowNumber || o.outflow_number || '—',
      outflowDate: o.outflowDate || o.outflow_date || o.createdAt,
      typeLabel: meta.typeLabel,
      subject: meta.subject,
      referenceNo: meta.referenceNo,
      doctorName: o.doctorName && o.doctorName !== '-' ? o.doctorName : (meta.linkedBilling?.doctorName || meta.linkedBilling?.doctor_name || '—'),
      totalValue: Number(o.totalValue || 0),
      totalSelling: meta.computedSelling,
      statusLabel: meta.statusLabel,
      effectiveStatusKey: meta.effectiveStatusKey,
      items: meta.curItems,
    }
  }

  const normalizeBillingOutflowForExport = (b) => ({
    id: b.id,
    outflowNumber: b.referenceNumber || '—',
    outflowDate: b.date,
    outflowType: 'BILLING',
    typeLabel: 'Billing Kasir',
    subject: b.patientName || '—',
    referenceNo: b.referenceNumber || '—',
    doctorName: '—',
    description: b.itemName || 'Obat / BHP Kasir',
    totalValue: Number(b.totalValue || 0),
    totalSelling: 0,
    statusLabel: b.paymentStatus || (b.isPaid ? 'LUNAS' : 'BELUM LUNAS'),
    effectiveStatusKey: b.isPaid ? 'LUNAS' : 'BELUM_LUNAS',
    items: [{
      itemName: b.itemName || 'Obat / BHP Kasir',
      quantity: Number(b.quantity || 0),
      unit: 'Unit',
      unitCost: Number(b.unitCost || 0),
      totalCost: Number(b.totalValue || 0),
      sellingPrice: 0,
      subtotalSale: 0,
    }],
  })

  const filtered = useMemo(() => {
    let result = []

    if (activeViewTab === 'PATIENT_MEDICINE') {
      result = consolidatedPatientMedOutflows
    } else if (activeViewTab === 'INTERNAL') {
      result = internalOutflows
    } else {
      // Gabungkan pengeluaran obat pasien yang sudah terkonsolidasi dengan pengeluaran internal
      result = [...consolidatedPatientMedOutflows, ...internalOutflows]
    }

    if (statusFilter !== 'ALL') {
      result = result.filter(o => {
        const meta = resolveOutflowMeta(o)
        if (statusFilter === 'CANCELLED') return meta.isCancelled
        if (statusFilter === 'POSTED') return !meta.isCancelled && o.status === 'POSTED'
        if (statusFilter === 'DRAFT') return !meta.isCancelled && o.status === 'DRAFT'
        if (statusFilter === 'LUNAS') return !meta.isCancelled && meta.isMed && meta.isPaid
        if (statusFilter === 'BELUM_LUNAS') return !meta.isCancelled && meta.isMed && !meta.isPaid
        return o.status === statusFilter
      })
    }

    if (search) {
      const q = search.toLowerCase()
      result = result.filter(o =>
        (o.outflowNumber || '').toLowerCase().includes(q) ||
        (o.description || '').toLowerCase().includes(q) ||
        (o.patientName || '').toLowerCase().includes(q) ||
        (o.prescriptionNo || '').toLowerCase().includes(q) ||
        (o.doctorName || '').toLowerCase().includes(q)
      )
    }

    // Urutkan presisi: tanggal terbaru di atas, dan jika tanggal sama, urutkan berdasarkan jam:menit transaksi (terbaru di atas)
    return result.sort((a, b) => {
      const dStrA = (a.outflowDate || a.outflow_date || a.createdAt || '').split('T')[0]
      const dStrB = (b.outflowDate || b.outflow_date || b.createdAt || '').split('T')[0]
      if (dStrA && dStrB && dStrA !== dStrB) {
        return dStrB.localeCompare(dStrA)
      }
      const timeA = new Date(a.createdAt || a.created_at || a.outflowDate || 0).getTime()
      const timeB = new Date(b.createdAt || b.created_at || b.outflowDate || 0).getTime()
      if (timeA && timeB && timeA !== timeB) return timeB - timeA
      const numA = a.outflowNumber || a.outflow_number || ''
      const numB = b.outflowNumber || b.outflow_number || ''
      return numB.localeCompare(numA)
    })
  }, [consolidatedPatientMedOutflows, internalOutflows, billings, itemsByOutflow, activeViewTab, statusFilter, search])

  // Data terfilter untuk Modal Unduh Laporan Pengeluaran Stok (Excel & PDF)
  const exportFilteredOutflows = useMemo(() => {
    let source = []
    if (exportOutflowType === 'BILLING') {
      source = (billingOutflows || []).map(normalizeBillingOutflowForExport)
    } else {
      const combined = [...consolidatedPatientMedOutflows, ...internalOutflows].map(normalizeOutflowForExport)
      if (exportOutflowType === 'ALL') {
        source = combined
      } else if (exportOutflowType === 'PATIENT_MEDICINE') {
        source = combined.filter(o => o.outflowType === 'PATIENT_MEDICINE' || (o.description || '').toLowerCase().includes('obat pasien'))
      } else if (exportOutflowType === 'INTERNAL_ALL') {
        source = combined.filter(o => o.outflowType !== 'PATIENT_MEDICINE' && !(o.description || '').toLowerCase().includes('obat pasien'))
      } else {
        source = combined.filter(o => o.outflowType === exportOutflowType)
      }
    }

    // Filter Periode
    if (exportPeriodType === 'DAILY') {
      source = source.filter(o => {
        const d = (o.outflowDate || o.createdAt || '').split('T')[0]
        if (exportStartDate && d < exportStartDate) return false
        if (exportEndDate && d > exportEndDate) return false
        return true
      })
    } else if (exportPeriodType === 'MONTHLY') {
      source = source.filter(o => {
        const d = new Date(o.outflowDate || o.createdAt)
        return d.getFullYear() === Number(exportYear) && (d.getMonth() + 1) === Number(exportMonth)
      })
    } else if (exportPeriodType === 'YEARLY') {
      source = source.filter(o => new Date(o.outflowDate || o.createdAt).getFullYear() === Number(exportYear))
    }

    // Filter Status
    if (exportStatusFilter !== 'ALL') {
      source = source.filter(o => {
        if (exportStatusFilter === 'ACTIVE') return o.effectiveStatusKey !== 'CANCELLED'
        return o.effectiveStatusKey === exportStatusFilter
      })
    }

    // Filter Kata Kunci
    if (exportSearch.trim()) {
      const q = exportSearch.trim().toLowerCase()
      source = source.filter(o =>
        (o.outflowNumber || '').toLowerCase().includes(q) ||
        (o.subject || '').toLowerCase().includes(q) ||
        (o.referenceNo || '').toLowerCase().includes(q) ||
        (o.doctorName || '').toLowerCase().includes(q) ||
        (o.description || '').toLowerCase().includes(q) ||
        (o.items || []).some(it => (it.itemName || it.item_name || '').toLowerCase().includes(q))
      )
    }

    return source.sort((a, b) => {
      const dStrA = (a.outflowDate || a.createdAt || '').split('T')[0]
      const dStrB = (b.outflowDate || b.createdAt || '').split('T')[0]
      if (dStrA && dStrB && dStrA !== dStrB) return dStrB.localeCompare(dStrA)
      return (b.outflowNumber || '').localeCompare(a.outflowNumber || '')
    })
  }, [
    consolidatedPatientMedOutflows,
    internalOutflows,
    billingOutflows,
    billings,
    itemsByOutflow,
    exportPeriodType,
    exportStartDate,
    exportEndDate,
    exportMonth,
    exportYear,
    exportOutflowType,
    exportStatusFilter,
    exportSearch,
  ])

  const exportPeriodLabel = useMemo(() => {
    const MONTHS_ID = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember']
    if (exportPeriodType === 'DAILY') {
      if (exportStartDate && exportEndDate) {
        return exportStartDate === exportEndDate ? fmtDate(exportStartDate) : `${fmtDate(exportStartDate)} s/d ${fmtDate(exportEndDate)}`
      }
      if (exportStartDate) return `Mulai ${fmtDate(exportStartDate)}`
      if (exportEndDate) return `Sampai ${fmtDate(exportEndDate)}`
    }
    if (exportPeriodType === 'MONTHLY') return `${MONTHS_ID[Number(exportMonth) - 1] || exportMonth} ${exportYear}`
    if (exportPeriodType === 'YEARLY') return `Tahun ${exportYear}`
    return 'Semua Periode'
  }, [exportPeriodType, exportStartDate, exportEndDate, exportMonth, exportYear])

  const exportTypeLabel = useMemo(() => {
    if (exportOutflowType === 'ALL') return 'Semua Tipe Pengeluaran'
    if (exportOutflowType === 'INTERNAL_ALL') return 'Pemakaian Internal & Non-Pasien'
    if (exportOutflowType === 'BILLING') return 'Sinkronisasi Billing Kasir'
    return OUTFLOW_TYPES.find(t => t.value === exportOutflowType)?.label || exportOutflowType
  }, [exportOutflowType])

  const exportStatusLabel = useMemo(() => {
    const map = {
      ALL: 'Semua Status',
      ACTIVE: 'Aktif (Non-Batal)',
      LUNAS: 'Lunas di Kasir',
      BELUM_LUNAS: 'Belum Lunas di Kasir',
      POSTED: 'Posted (Internal)',
      DRAFT: 'Draft',
      CANCELLED: 'Dibatalkan (Batal Periksa)',
    }
    return map[exportStatusFilter] || exportStatusFilter
  }, [exportStatusFilter])

  const openExportReportModal = () => {
    // Pre-sync filter modal dengan tab & status aktif agar praktis
    if (activeViewTab === 'PATIENT_MEDICINE') setExportOutflowType('PATIENT_MEDICINE')
    else if (activeViewTab === 'INTERNAL') setExportOutflowType('INTERNAL_ALL')
    else if (activeViewTab === 'BILLING') setExportOutflowType('BILLING')
    else setExportOutflowType('ALL')

    setExportStatusFilter(statusFilter || 'ALL')
    setExportSearch(search || '')
    setModal('export_report')
  }

  const handleQuickExport = (format) => {
    const rows = activeViewTab === 'BILLING'
      ? (billingOutflows || []).map(normalizeBillingOutflowForExport)
      : filtered.map(normalizeOutflowForExport)

    if (rows.length === 0) {
      toast.error('Tidak ada data pengeluaran stok pada tampilan saat ini untuk diunduh.')
      return
    }

    const tabLabelMap = {
      ALL: 'Semua Pengeluaran',
      PATIENT_MEDICINE: 'Obat Pasien (Apotek)',
      INTERNAL: 'Pemakaian Internal & Donasi',
      BILLING: 'Sinkronisasi Billing Kasir',
    }
    const statusLabelMap = {
      ALL: 'Semua Status',
      DRAFT: 'Draft',
      POSTED: 'Posted',
      LUNAS: 'Lunas',
      BELUM_LUNAS: 'Belum Lunas',
      CANCELLED: 'Dibatalkan',
    }

    const payload = {
      outflows: rows,
      periodLabel: 'Semua Periode',
      typeLabel: tabLabelMap[activeViewTab] || 'Semua Pengeluaran',
      statusLabel: activeViewTab === 'BILLING' ? 'Semua Status' : (statusLabelMap[statusFilter] || statusFilter),
      branchName: activeBranch?.entityName || '',
      appSettings,
    }

    try {
      if (format === 'excel') {
        exportStockOutflowExcel(payload)
        toast.success(`Laporan Pengeluaran Stok Excel (${rows.length} transaksi) berhasil diunduh.`)
      } else {
        exportStockOutflowPDF(payload)
        toast.success(`Laporan Pengeluaran Stok PDF (${rows.length} transaksi) berhasil diunduh.`)
      }
    } catch (err) {
      console.error('[handleQuickExport] Error:', err)
      toast.error(`Gagal mengunduh laporan: ${err.message}`)
    }
  }

  const selectedItems = useMemo(() => {
    if (!selected?.id) return []
    if (Array.isArray(selected.combinedItems) && selected.combinedItems.length > 0) {
      return selected.combinedItems
    }
    const oId = String(selected.id)
    const directItems = (outflowItems || []).filter(i => String(i.outflowId || i.outflow_id) === oId)
    if (directItems.length > 0) return directItems
    if (Array.isArray(selected.allOutflowIds)) {
      return (outflowItems || []).filter(i => selected.allOutflowIds.includes(String(i.outflowId || i.outflow_id)))
    }
    return []
  }, [outflowItems, selected])

  const activeOutflowIds = useMemo(() => {
    return new Set((outflows || []).filter(o => o.status !== 'CANCELLED').map(o => o.id))
  }, [outflows])

  const totalQtyOut = useMemo(() => {
    const manualQty = (outflowItems || [])
      .filter(i => activeOutflowIds.has(i.outflowId || i.outflow_id))
      .reduce((sum, i) => sum + (parseFloat(i.quantity) || 0), 0)
    const billingQty = (billingOutflows || []).reduce((sum, i) => sum + (parseFloat(i.quantity) || 0), 0)
    return manualQty + billingQty
  }, [outflowItems, activeOutflowIds, billingOutflows])

  const totalValueOut = useMemo(() => {
    const manualVal = (outflows || [])
      .filter(o => o.status !== 'CANCELLED')
      .reduce((sum, o) => sum + (parseFloat(o.totalValue) || 0), 0)
    const billingVal = (billingOutflows || []).reduce((sum, o) => sum + (parseFloat(o.totalValue) || 0), 0)
    return manualVal + billingVal
  }, [outflows, billingOutflows])

  const totalValue = items.reduce((sum, i) => sum + (i.totalCost || 0), 0)

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="page-title font-sans">Pengeluaran Stok</h1>
          <p className="text-sm text-slate-400 mt-0.5 font-sans">
            Pencatatan pengeluaran stok non-billing dan riwayat dari transaksi kasir
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-lg text-xs font-semibold text-white bg-sky-600 hover:bg-sky-700 shadow-sm transition-all active:scale-95 whitespace-nowrap cursor-pointer font-sans"
            onClick={openExportReportModal}
            title="Filter & Unduh Laporan Pengeluaran Stok (Excel & PDF)"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Unduh Laporan</span>
          </button>
          <button
            type="button"
            className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-lg text-xs font-semibold text-white bg-rose-600 hover:bg-rose-700 shadow-sm transition-all active:scale-95 whitespace-nowrap cursor-pointer font-sans"
            onClick={() => setModal('cancelled_med_report')}
            title="Lihat & unduh Laporan Pengeluaran Obat Pasien Dibatalkan (PDF & Excel)"
          >
            <XCircle className="w-3.5 h-3.5" />
            <span>Laporan Obat Batal</span>
            {cancelledPatientOutflows.length > 0 && (
              <span className="ml-0.5 px-1.5 py-0.25 text-[11px] font-extrabold bg-white text-rose-700 rounded-full leading-tight">
                {cancelledPatientOutflows.length}
              </span>
            )}
          </button>
          <button
            type="button"
            className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 shadow-sm transition-all active:scale-95 whitespace-nowrap cursor-pointer font-sans"
            onClick={() => { resetPatientMedForm(); setModal('patient_medicine') }}
          >
            <Pill className="w-3.5 h-3.5" />
            <span>Pengeluaran Obat Pasien</span>
          </button>
          <button
            type="button"
            className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-lg text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 shadow-sm transition-all active:scale-95 whitespace-nowrap cursor-pointer font-sans"
            onClick={() => { resetForm(); setModal('new') }}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Pengeluaran Baru</span>
          </button>
        </div>
      </div>

      {/* Modern Compact Score Cards — Vibrant Solid Colors */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-xl p-3.5 shadow-sm" style={{ background: '#2563EB' }}>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-blue-100 font-sans">Total Outflow Manual</p>
              <p className="text-xl font-extrabold text-white tracking-tight font-sans mt-0.5">
                {fmtNum((outflows || []).length)} <span className="text-xs font-semibold text-blue-200 font-sans">transaksi</span>
              </p>
            </div>
            <div className="w-8 h-8 rounded-lg bg-white/20 text-white flex items-center justify-center">
              <Package className="w-4 h-4" />
            </div>
          </div>
        </div>

        <div className="rounded-xl p-3.5 shadow-sm" style={{ background: '#059669' }}>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-100 font-sans">Total Kuantitas Outflow</p>
              <p className="text-xl font-extrabold text-white tracking-tight font-sans mt-0.5">
                {fmtNum(totalQtyOut)} <span className="text-xs font-semibold text-emerald-200 font-sans">unit</span>
              </p>
            </div>
            <div className="w-8 h-8 rounded-lg bg-white/20 text-white flex items-center justify-center">
              <TrendingDown className="w-4 h-4" />
            </div>
          </div>
        </div>

        <div className="rounded-xl p-3.5 shadow-sm" style={{ background: '#7C3AED' }}>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-purple-100 font-sans">Total Nilai HPP</p>
              <p className="text-xl font-extrabold text-white tracking-tight font-sans mt-0.5">
                {fmtIDR(totalValueOut)}
              </p>
            </div>
            <div className="w-8 h-8 rounded-lg bg-white/20 text-white flex items-center justify-center">
              <Layers className="w-4 h-4" />
            </div>
          </div>
        </div>

        <div className="rounded-xl p-3.5 shadow-sm" style={{ background: '#D97706' }}>
          <div className="flex items-center justify-between">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-amber-100 font-sans">Riwayat Billing Kasir</p>
              <p className="text-xl font-extrabold text-white tracking-tight font-sans mt-0.5">
                {fmtNum(billingOutflows.length)} <span className="text-xs font-semibold text-amber-200 font-sans">item</span>
              </p>
            </div>
            <div className="w-8 h-8 rounded-lg bg-white/20 text-white flex items-center justify-center">
              <CheckCircle className="w-4 h-4" />
            </div>
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="card">
        <div className="border-b border-slate-200">
          <div className="flex flex-wrap gap-1 px-4">
            <button
              className={`px-4 py-3 text-sm font-bold border-b-2 transition-all font-sans flex items-center gap-2 ${
                activeViewTab === 'ALL'
                  ? 'border-primary-600 text-primary-700 bg-primary-50/50'
                  : 'border-transparent text-slate-500 hover:text-slate-700'
              }`}
              onClick={() => setActiveViewTab('ALL')}
            >
              <Package className="w-4 h-4" />
              <span>Semua Pengeluaran</span>
              <span className="text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 font-mono font-bold">
                {fmtNum(consolidatedPatientMedOutflows.length + internalOutflows.length)}
              </span>
            </button>

            <button
              className={`px-4 py-3 text-sm font-bold border-b-2 transition-all font-sans flex items-center gap-2 ${
                activeViewTab === 'PATIENT_MEDICINE'
                  ? 'border-emerald-600 text-emerald-700 bg-emerald-50/50'
                  : 'border-transparent text-slate-500 hover:text-slate-700'
              }`}
              onClick={() => setActiveViewTab('PATIENT_MEDICINE')}
            >
              <Pill className="w-4 h-4 text-emerald-600" />
              <span>Pengeluaran Obat Pasien (Apotek)</span>
              <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-mono font-bold">
                {fmtNum(patientMedOutflows.length)}
              </span>
            </button>

            <button
              className={`px-4 py-3 text-sm font-bold border-b-2 transition-all font-sans flex items-center gap-2 ${
                activeViewTab === 'INTERNAL'
                  ? 'border-blue-600 text-blue-700 bg-blue-50/50'
                  : 'border-transparent text-slate-500 hover:text-slate-700'
              }`}
              onClick={() => setActiveViewTab('INTERNAL')}
            >
              <Layers className="w-4 h-4 text-blue-600" />
              <span>Pemakaian Internal & Donasi</span>
              <span className="text-xs px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 font-mono font-bold">
                {fmtNum(internalOutflows.length)}
              </span>
            </button>

            <button
              className={`px-4 py-3 text-sm font-bold border-b-2 transition-all font-sans flex items-center gap-2 ${
                activeViewTab === 'BILLING'
                  ? 'border-amber-600 text-amber-700 bg-amber-50/50'
                  : 'border-transparent text-slate-500 hover:text-slate-700'
              }`}
              onClick={() => setActiveViewTab('BILLING')}
            >
              <TrendingDown className="w-4 h-4 text-amber-600" />
              <span>Sinkronisasi Billing Kasir</span>
              <span className="text-xs px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-mono font-bold">
                {fmtNum(billingOutflows.length)}
              </span>
            </button>
          </div>
        </div>

        {/* Outflows Master Table */}
        {activeViewTab !== 'BILLING' && (
          <>
            <div className="card-body border-b border-slate-100 py-3.5">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5 flex-1">
                  <SearchInput
                    value={search}
                    onChange={setSearch}
                    placeholder="Cari no. pengeluaran, nama pasien, dokter, atau resep..."
                    className="w-full sm:w-72 md:w-80"
                  />
                  <select
                    className="form-select w-full sm:w-48 h-9 py-1.5 text-xs font-medium"
                    value={statusFilter}
                    onChange={e => setStatusFilter(e.target.value)}
                  >
                    <option value="ALL">Semua Status</option>
                    <option value="LUNAS">Lunas (Obat Pasien)</option>
                    <option value="BELUM_LUNAS">Belum Lunas (Obat Pasien)</option>
                    <option value="POSTED">Posted</option>
                    <option value="DRAFT">Draft</option>
                    <option value="CANCELLED">Dibatalkan (Batal Periksa)</option>
                  </select>
                </div>
                <div className="flex flex-wrap items-center justify-between lg:justify-end gap-2.5 shrink-0">
                  <span className="text-xs text-slate-500 font-sans font-medium mr-1">
                    Menampilkan <strong className="text-slate-800">{fmtNum(filtered.length)}</strong> pengeluaran
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      className="inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 shadow-sm transition-all active:scale-95 whitespace-nowrap cursor-pointer font-sans"
                      onClick={openExportReportModal}
                      title="Atur filter periode, tipe, dan status sebelum mengunduh laporan"
                    >
                      <Filter className="w-3.5 h-3.5" />
                      <span>Filter Unduhan</span>
                    </button>
                    <button
                      type="button"
                      className="inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 shadow-sm transition-all active:scale-95 whitespace-nowrap cursor-pointer font-sans"
                      onClick={() => handleQuickExport('excel')}
                      title="Unduh data pengeluaran stok pada tabel ini dalam format Excel (.xlsx)"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      <span>Excel</span>
                    </button>
                    <button
                      type="button"
                      className="inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold text-white bg-red-600 hover:bg-red-700 shadow-sm transition-all active:scale-95 whitespace-nowrap cursor-pointer font-sans"
                      onClick={() => handleQuickExport('pdf')}
                      title="Unduh data pengeluaran stok pada tabel ini dalam format PDF (.pdf)"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>PDF</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
            <div className="w-full overflow-x-auto">
              <table className="w-full text-left border-collapse table-auto">
                <thead>
                  <tr className="bg-slate-100 border-b border-slate-200 text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                    <th className="py-2.5 px-3 whitespace-nowrap" style={{ width: '130px' }}>No. Pengeluaran</th>
                    <th className="py-2.5 px-3 whitespace-nowrap" style={{ width: '90px' }}>Tanggal</th>
                    <th className="py-2.5 px-3 whitespace-nowrap" style={{ width: '120px' }}>Tipe</th>
                    <th className="py-2.5 px-3" style={{ minWidth: '180px' }}>Pasien / Keterangan</th>
                    <th className="py-2.5 px-3" style={{ minWidth: '220px' }}>Daftar Obat & BHP</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap" style={{ width: '120px' }}>Total Harga Jual</th>
                    <th className="py-2.5 px-3 text-right whitespace-nowrap" style={{ width: '110px' }}>Total HPP Modal</th>
                    <th className="py-2.5 px-3 text-center whitespace-nowrap" style={{ width: '110px' }}>Status Kasir</th>
                    <th style={{ width: '50px' }} className="py-2.5 px-2 text-center">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white text-xs">
                  {filtered.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="text-center py-12 text-slate-400 font-sans">
                        Tidak ada data pengeluaran stok yang sesuai filter.
                      </td>
                    </tr>
                  ) : (
                    filtered.map(o => {
                      const isMed = o.outflowType === 'PATIENT_MEDICINE' || (o.description || '').toLowerCase().includes('obat pasien')
                      const curItems = (Array.isArray(o.combinedItems) && o.combinedItems.length > 0) ? o.combinedItems : (itemsByOutflow[o.id] || [])
                      const billingRecord = (billings || []).find(
                        b =>
                          b.id === (o.billingId || o.billing_id) ||
                          (o.prescriptionNo && o.prescriptionNo !== '—' && (b.billingNumber === o.prescriptionNo || b.billing_number === o.prescriptionNo))
                      )
                      const isPaid = isMed
                        ? Boolean(billingRecord && ['PAID', 'LUNAS'].includes((billingRecord.status || '').toUpperCase()))
                        : (o.status === 'POSTED')
                      
                      const computedSelling = Number(o.totalSelling || o.total_selling || curItems.reduce((s, it) => s + Number(it.subtotalSale || it.subtotal_sale || (Number(it.quantity) * Number(it.sellingPrice || it.selling_price || 0))), 0) || 0)

                      const isCancelledRow = (o.status || '').toUpperCase() === 'CANCELLED' || (billingRecord && (billingRecord.status || '').toUpperCase() === 'CANCELLED')

                      return (
                        <tr key={o.id} className={`transition-colors ${isCancelledRow ? 'bg-red-50/40 hover:bg-red-50/70' : 'hover:bg-slate-50'}`}>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-primary-700 font-bold whitespace-nowrap">
                            {o.outflowNumber}
                          </td>
                          <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                            {fmtDate(o.outflowDate || o.createdAt)}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {isMed ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                                <Pill className="w-3 h-3 text-emerald-600" /> Obat Pasien
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-blue-100 text-blue-800 border border-blue-200">
                                <Package className="w-3 h-3 text-blue-600" /> {OUTFLOW_TYPES.find(t => t.value === o.outflowType)?.label || o.outflowType}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            {isMed ? (
                              <div>
                                <div className="font-bold text-slate-900 text-xs">
                                  {o.patientName || (o.description?.match(/Pasien:\s*([^(]+)/)?.[1]?.trim()) || 'Pasien Umum'}
                                </div>
                                <div className="text-[10px] font-mono text-emerald-700">
                                  No. {o.prescriptionNo || (o.description?.match(/No\. Billing:\s*([^)]+)/)?.[1]?.trim()) || '—'}
                                </div>
                                {o.doctorName && o.doctorName !== '-' && (
                                  <div className="text-[10px] text-slate-500">
                                    Dokter: {o.doctorName}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <div className="text-slate-700 text-xs font-medium">
                                {o.description || 'Pemakaian Internal Klinik'}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3">
                            {curItems.length > 0 ? (
                              <div className="space-y-1">
                                {curItems.map((it, idx) => (
                                  <div key={idx} className="flex items-center justify-between gap-2 text-xs">
                                    <span className="text-slate-800 font-medium">
                                      • {it.itemName || it.item_name}
                                    </span>
                                    <span className="text-[11px] font-mono font-bold text-slate-600 shrink-0">
                                      {fmtNum(it.quantity)} {it.unit || 'Unit'}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <div className="text-slate-500 text-xs italic">
                                {o.description}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right font-sans text-xs font-extrabold text-emerald-700 whitespace-nowrap">
                            {isMed ? fmtIDR(computedSelling) : '—'}
                          </td>
                          <td className="py-2.5 px-3 text-right font-sans text-xs font-bold text-slate-800 whitespace-nowrap">
                            {fmtIDR(o.totalValue || 0)}
                          </td>
                          <td className="py-2.5 px-3 text-center whitespace-nowrap">
                            {isMed ? (
                              isCancelledRow ? (
                                <div className="flex flex-col items-center gap-0.5">
                                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded text-[10px] font-extrabold bg-red-100 text-red-700 border border-red-300 shadow-xs">
                                    ✕ BATAL PERIKSA
                                  </span>
                                  <span className="text-[9px] font-semibold text-emerald-700">Stok Tetap Utuh</span>
                                </div>
                              ) : isPaid ? (
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded text-[10px] font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-300 shadow-xs">
                                  ✓ LUNAS
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded text-[10px] font-extrabold bg-amber-100 text-amber-800 border border-amber-300 shadow-xs">
                                  ⏳ BELUM LUNAS
                                </span>
                              )
                            ) : (
                              <StatusBadge status={o.status} />
                            )}
                          </td>
                          <td className="py-2.5 px-2 text-center whitespace-nowrap">
                            <div className="flex items-center justify-center gap-1">
                              <button
                                className="btn-ghost p-1.5 hover:bg-slate-100 text-slate-600 hover:text-primary-700 rounded-lg transition"
                                onClick={() => { setSelected(o); setModal('view') }}
                                title="Lihat rincian lengkap pengeluaran obat ini"
                              >
                                <Eye className="w-4 h-4" />
                              </button>
                              {isMed && (
                                isPaid ? (
                                  <button
                                    className="p-1.5 rounded-lg text-slate-300 cursor-not-allowed bg-slate-50 opacity-50"
                                    disabled
                                    title="Tagihan sudah lunas di kasir, resep terkunci dan tidak dapat diedit atau dibatalkan"
                                  >
                                    <Lock className="w-3.5 h-3.5" />
                                  </button>
                                ) : (
                                  <>
                                    {o.status !== 'CANCELLED' && (
                                      <button
                                        className="p-1.5 rounded-lg text-amber-600 hover:text-amber-800 hover:bg-amber-50 transition"
                                        onClick={() => handleOpenEditPatientMed(o)}
                                        title="Edit resep obat pasien (tersambung ke kasir)"
                                      >
                                        <Pencil className="w-3.5 h-3.5" />
                                      </button>
                                    )}
                                    <button
                                      className="p-1.5 rounded-lg text-red-600 hover:text-red-800 hover:bg-red-50 transition"
                                      onClick={() => handleCancelPatientOutflow(o)}
                                      title={o.status === 'CANCELLED' ? 'Hapus riwayat pengeluaran obat yang dibatalkan' : 'Batalkan & hapus pengeluaran obat (kurangi tagihan kasir)'}
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </>
                                )
                              )}
                            </div>
                          </td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}

        {/* Billing Outflows Tab */}
        {activeViewTab === 'BILLING' && (
          <>
            <div className="card-body border-b border-slate-100">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-600 font-medium">
                  Riwayat sinkronisasi pengeluaran obat &amp; BHP dari transaksi Billing Kasir ({fmtNum(billingOutflows.length)} item)
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    className="inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 shadow-sm transition-all active:scale-95 whitespace-nowrap cursor-pointer font-sans"
                    onClick={openExportReportModal}
                  >
                    <Filter className="w-3.5 h-3.5" />
                    <span>Filter Unduhan</span>
                  </button>
                  <button
                    type="button"
                    className="inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 shadow-sm transition-all active:scale-95 whitespace-nowrap cursor-pointer font-sans"
                    onClick={() => handleQuickExport('excel')}
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>Excel</span>
                  </button>
                  <button
                    type="button"
                    className="inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg text-xs font-semibold text-white bg-red-600 hover:bg-red-700 shadow-sm transition-all active:scale-95 whitespace-nowrap cursor-pointer font-sans"
                    onClick={() => handleQuickExport('pdf')}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>PDF</span>
                  </button>
                </div>
              </div>
            </div>
            <div className="w-full overflow-x-auto">
            <table className="w-full text-left border-collapse table-auto">
              <thead>
                <tr className="bg-slate-100 border-b border-slate-200 text-[11px] font-bold text-slate-700 uppercase tracking-wider">
                  <th className="py-2.5 px-3" style={{ width: '90px' }}>Tanggal</th>
                  <th className="py-2.5 px-3" style={{ width: '130px' }}>No. Billing</th>
                  <th className="py-2.5 px-3" style={{ minWidth: '130px' }}>Nama Pasien</th>
                  <th className="py-2.5 px-3" style={{ minWidth: '160px' }}>Item Obat / Farmasi</th>
                  <th className="py-2.5 px-3 text-right" style={{ width: '60px' }}>Qty</th>
                  <th className="py-2.5 px-3 text-right" style={{ width: '110px' }}>Harga Pokok (FIFO)</th>
                  <th className="py-2.5 px-3 text-right" style={{ width: '120px' }}>Total HPP</th>
                  <th className="py-2.5 px-3 text-center" style={{ width: '120px' }}>Status Pembayaran</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white text-xs">
                {billingOutflows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="text-center py-12 text-slate-400 font-sans">
                      Belum ada pengeluaran obat dari billing kasir.
                    </td>
                  </tr>
                ) : (
                  billingOutflows.map(o => (
                    <tr key={o.id} className="hover:bg-slate-50 transition-colors">
                      <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">{fmtDate(o.date)}</td>
                      <td className="py-2.5 px-3 font-mono text-[11px] text-primary-700 font-bold whitespace-nowrap">{o.referenceNumber}</td>
                      <td className="py-2.5 px-3 font-medium text-slate-800">{o.patientName}</td>
                      <td className="py-2.5 px-3 text-slate-700 font-medium">{o.itemName}</td>
                      <td className="py-2.5 px-3 text-right font-sans font-bold text-slate-800 whitespace-nowrap">{fmtNum(o.quantity)}</td>
                      <td className="py-2.5 px-3 text-right font-sans font-medium text-slate-700 whitespace-nowrap">{fmtIDR(o.unitCost)}</td>
                      <td className="py-2.5 px-3 text-right font-sans font-extrabold text-slate-800 whitespace-nowrap">{fmtIDR(o.totalValue)}</td>
                      <td className="py-2.5 px-3 text-center whitespace-nowrap">
                        {o.isPaid ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded text-[10px] font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-300 shadow-xs">
                            ✓ LUNAS
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded text-[10px] font-extrabold bg-amber-100 text-amber-800 border border-amber-300 shadow-xs">
                            ⏳ BELUM LUNAS
                          </span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              {billingOutflows.length > 0 && (
                <tfoot>
                  <tr className="bg-slate-50 text-xs font-semibold">
                    <td colSpan={6} className="py-2.5 px-3 text-right font-bold text-slate-700 pr-4">TOTAL NILAI HPP BILLING</td>
                    <td className="py-2.5 px-3 text-right font-mono text-primary-700 font-bold">
                      {fmtIDR(billingOutflows.reduce((sum, o) => sum + o.totalValue, 0))}
                    </td>
                    <td></td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          </>
        )}
      </div>

      {/* New Outflow Modal */}
      <Modal
        open={modal === 'new'}
        onClose={() => { if (!isSaving) setModal(null) }}
        title={`Pengeluaran Stok Baru — ${outflowNumber}`}
        size="xl"
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              className="inline-flex items-center justify-center gap-1.5 h-9 px-4 rounded-lg text-xs font-semibold text-white bg-amber-500 hover:bg-amber-600 shadow-sm transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              onClick={() => setModal(null)}
              disabled={isSaving}
            >
              Batal
            </button>
            <button
              type="button"
              className="inline-flex items-center justify-center gap-1.5 h-9 px-4 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 shadow-sm transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              onClick={handleSave}
              disabled={isSaving}
            >
              {isSaving ? (
                <><span className="animate-spin">⏳</span> Menyimpan...</>
              ) : (
                <><CheckCircle className="w-4 h-4" /> Simpan Pengeluaran</>
              )}
            </button>
          </div>
        }
      >
        <div className="space-y-5">
          {/* Header Info */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="form-label">Tanggal Pengeluaran *</label>
              <input
                type="date"
                className="form-input"
                value={outflowDate}
                onChange={e => handleOutflowDateChange(e.target.value)}
              />
            </div>
            <div>
              <label className="form-label">Tipe Pengeluaran *</label>
              <select
                className="form-select"
                value={outflowType}
                onChange={e => setOutflowType(e.target.value)}
              >
                {OUTFLOW_TYPES.map(t => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </select>
            </div>
            <div className="md:col-span-1">
              <label className="form-label">No. Pengeluaran</label>
              <input
                type="text"
                className="form-input bg-slate-50"
                value={outflowNumber}
                disabled
              />
            </div>
          </div>

          <div>
            <label className="form-label">Deskripsi / Keterangan *</label>
            <textarea
              className="form-input"
              rows={2}
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="Jelaskan tujuan atau alasan pengeluaran stok ini..."
            />
          </div>

          {/* Items */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="form-label mb-0">Item yang Dikeluarkan *</label>
              <button
                type="button"
                className="inline-flex items-center justify-center gap-1 h-8 px-3 rounded-lg text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 shadow-sm transition-all active:scale-95 cursor-pointer"
                onClick={addItem}
                disabled={isSaving}
              >
                <Plus className="w-3.5 h-3.5" />Tambah Item
              </button>
            </div>

            {items.length > 0 && (
              <div className="border border-slate-200 rounded-xl overflow-visible">
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th style={{ width: 100 }} className="text-right">Qty</th>
                      <th style={{ width: 130 }} className="text-right">Harga Pokok</th>
                      <th style={{ width: 130 }} className="text-right">Total</th>
                      <th style={{ width: 40 }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map(item => {
                      const stockInfo = item.itemId ? getItemStockAsOfDate(item.itemId, outflowDate) : { eligibleStock: 0, totalStock: 0, excludedFutureStock: 0 }
                      const avail = stockInfo.eligibleStock
                      const isOver = item.itemId && Number(item.quantity) > avail

                      return (
                        <tr key={item.id}>
                          <td>
                            <div>
                              <SearchableSelect
                                value={item.itemId}
                                onChange={val => updateItem(item.id, 'itemId', val)}
                                options={pharmacyOptions}
                                placeholder="— Pilih Item Farmasi / Medis —"
                                hideValue={true}
                                searchPlaceholder="Ketik nama item, kode, atau SKU..."
                              />
                              {item.itemId && (
                                <div className="space-y-1 mt-1">
                                  <div className={`flex items-center gap-1.5 text-[11px] font-semibold px-2 py-0.5 rounded border ${avail > 0 ? 'text-emerald-700 bg-emerald-50 border-emerald-200' : 'text-red-700 bg-red-50 border-red-200'
                                    }`}>
                                    <Package className="w-3.5 h-3.5" />
                                    <span>Stok Tersedia per {fmtDate(outflowDate)}: <strong>{fmtNum(avail)} {item.unit || 'unit'}</strong></span>
                                  </div>
                                  {stockInfo.excludedFutureStock > 0 && (
                                    <div className="text-[10px] font-medium px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200">
                                      ⓘ {fmtNum(stockInfo.excludedFutureStock)} {item.unit || 'unit'} berasal dari pembelian setelah {fmtDate(outflowDate)} (dikecualikan secara kronologis).
                                    </div>
                                  )}
                                  {Array.isArray(item.selectedBatches) && item.selectedBatches.length > 0 && (
                                    <div className="text-[10px] font-mono text-slate-600 bg-slate-50 border border-slate-200 rounded px-2 py-1">
                                      Batch terpilih:{' '}
                                      {item.selectedBatches.map((b, bi) => (
                                        <span key={bi} className="inline-block mr-2 font-semibold text-primary-700">
                                          {b.batchNumber || 'Batch'} ({b.expiryDate ? `ED ${fmtDate(b.expiryDate)}` : 'No ED'}) × {fmtNum(b.qty)}
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          </td>
                          <td>
                            <input
                              type="number"
                              className={`form-input text-right text-xs py-1 w-24 font-bold ${isOver ? 'border-red-500 text-red-600 bg-red-50 ring-2 ring-red-200' : ''
                                }`}
                              value={item.quantity}
                              min={1}
                              max={avail > 0 ? avail : 1}
                              onChange={e => updateItem(item.id, 'quantity', e.target.value)}
                            />
                            {isOver && (
                              <p className="text-[10px] text-red-600 font-bold mt-1 text-right">
                                Melebihi stok ({fmtNum(avail)})
                              </p>
                            )}
                          </td>
                          <td className="text-right font-sans font-bold text-slate-700 text-sm">{fmtIDR(item.unitCost)}</td>
                          <td className="text-right font-sans font-extrabold text-slate-900 text-sm">{fmtIDR(item.totalCost)}</td>
                          <td>
                            <button
                              type="button"
                              onClick={() => removeItem(item.id)}
                              className="p-1 text-slate-300 hover:text-red-500"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-50">
                      <td colSpan={3} className="text-right font-sans font-bold text-slate-700 pr-4">Total Nilai</td>
                      <td className="text-right font-sans font-extrabold text-primary-700 text-base">{fmtIDR(totalValue)}</td>
                      <td></td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </div>
      </Modal>

      {/* View Detail Modal */}
      <Modal
        open={modal === 'view'}
        onClose={() => setModal(null)}
        title={`Detail Pengeluaran — ${selected?.outflowNumber}`}
        size="lg"
        footer={(() => {
          if (!selected) return null
          const isMedView = selected.outflowType === 'PATIENT_MEDICINE' || (selected.description || '').toLowerCase().includes('obat pasien')
          const billingRec = (billings || []).find(
            b =>
              b.id === (selected.billingId || selected.billing_id) ||
              (selected.prescriptionNo && selected.prescriptionNo !== '—' && (b.billingNumber === selected.prescriptionNo || b.billing_number === selected.prescriptionNo))
          )
          const isPaidView = isMedView
            ? Boolean(billingRec && ['PAID', 'LUNAS'].includes((billingRec.status || '').toUpperCase()))
            : (selected.status === 'POSTED')

          return (
            <>
              <button
                type="button"
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-lg text-xs font-semibold text-white bg-amber-500 hover:bg-amber-600 shadow-sm transition-all active:scale-95 cursor-pointer"
                onClick={() => setModal(null)}
              >
                Tutup
              </button>
              {isMedView && !isPaidView && (
                <button
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold text-white bg-red-600 hover:bg-red-700 transition"
                  onClick={() => handleCancelPatientOutflow(selected)}
                >
                  <Trash2 className="w-3.5 h-3.5" /> Batalkan & Hapus Pengeluaran
                </button>
              )}
            </>
          )
        })()}
      >
        {selected && (() => {
          const isMed = selected.outflowType === 'PATIENT_MEDICINE' || (selected.description || '').toLowerCase().includes('obat pasien')
          const billingRecord = (billings || []).find(
            b =>
              b.id === (selected.billingId || selected.billing_id) ||
              (selected.prescriptionNo && selected.prescriptionNo !== '—' && (b.billingNumber === selected.prescriptionNo || b.billing_number === selected.prescriptionNo))
          )
          const isPaid = isMed
            ? Boolean(billingRecord && ['PAID', 'LUNAS'].includes((billingRecord.status || '').toUpperCase()))
            : (selected.status === 'POSTED')

          const totalSelling = selectedItems.reduce((sum, it) => sum + Number(it.subtotalSale || it.subtotal_sale || (Number(it.quantity) * Number(it.sellingPrice || it.selling_price || 0))), 0) || Number(selected.totalSelling || 0)
          const totalHpp = Number(selected.totalValue || selectedItems.reduce((s, it) => s + Number(it.totalCost || it.total_cost || 0), 0) || 0)
          const grossProfit = totalSelling - totalHpp

          return (
            <div className="space-y-4">
              {isMed && (
                <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-emerald-600 text-white flex items-center justify-center font-bold">
                      <UserCheck className="w-5 h-5" />
                    </div>
                    <div>
                      <p className="text-sm font-extrabold text-emerald-950 font-sans">
                        {selected.patientName || (selected.description?.match(/Pasien:\s*([^(]+)/)?.[1]?.trim()) || 'Pasien Umum'}
                      </p>
                      <p className="text-xs text-emerald-700 font-mono">
                        No. Billing / Resep: <strong>{selected.prescriptionNo || (selected.description?.match(/No\. Billing:\s*([^)]+)/)?.[1]?.trim()) || '—'}</strong>
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {(selected.status === 'CANCELLED' || (billingRecord && (billingRecord.status || '').toUpperCase() === 'CANCELLED')) ? (
                      <span className="px-3 py-1 rounded-full text-xs font-extrabold bg-red-600 text-white shadow-xs">
                        ✕ DIBATALKAN KASIR — STOK TETAP UTUH
                      </span>
                    ) : isPaid ? (
                      <span className="px-3 py-1 rounded-full text-xs font-extrabold bg-emerald-600 text-white shadow-xs">
                        ✓ LUNAS DI KASIR
                      </span>
                    ) : (
                      <span className="px-3 py-1 rounded-full text-xs font-extrabold bg-amber-500 text-white shadow-xs">
                        ⏳ BELUM LUNAS DI KASIR
                      </span>
                    )}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs bg-slate-50 p-3 rounded-xl border border-slate-200">
                <div>
                  <span className="text-slate-500 block">No. Pengeluaran:</span>
                  <strong className="font-mono text-primary-700 font-bold">{selected.outflowNumber}</strong>
                </div>
                <div>
                  <span className="text-slate-500 block">Tanggal:</span>
                  <strong className="text-slate-800">{fmtDate(selected.outflowDate || selected.createdAt)}</strong>
                </div>
                <div>
                  <span className="text-slate-500 block">Tipe Pengeluaran:</span>
                  <span className="font-semibold text-slate-800">
                    {OUTFLOW_TYPES.find(t => t.value === selected.outflowType)?.label || selected.outflowType}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Dokter Pemeriksa:</span>
                  <strong className="text-slate-800">{selected.doctorName || '-'}</strong>
                </div>
                <div className="col-span-2 md:col-span-4 pt-1 border-t border-slate-200">
                  <span className="text-slate-500">Keterangan:</span>
                  <p className="text-slate-700 mt-0.5">{selected.description}</p>
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-left border-collapse table-auto text-xs">
                  <thead className="bg-slate-100 text-[11px] font-bold text-slate-700 uppercase">
                    <tr>
                      <th className="py-2 px-3">Item Obat & BHP</th>
                      <th className="py-2 px-3 text-center" style={{ width: '80px' }}>Qty</th>
                      {isMed && <th className="py-2 px-3 text-right" style={{ width: '110px' }}>Harga Jual</th>}
                      {isMed && <th className="py-2 px-3 text-right" style={{ width: '120px' }}>Subtotal Jual</th>}
                      <th className="py-2 px-3 text-right" style={{ width: '100px' }}>HPP Unit</th>
                      <th className="py-2 px-3 text-right" style={{ width: '110px' }}>Total HPP</th>
                      {isMed && <th className="py-2 px-3 text-right" style={{ width: '100px' }}>Margin</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {selectedItems.map(item => {
                      const itemSell = Number(item.sellingPrice || item.selling_price || 0)
                      const itemQty = Number(item.quantity || 1)
                      const itemTotalSell = Number(item.subtotalSale || item.subtotal_sale || (itemQty * itemSell))
                      const itemCost = Number(item.unitCost || item.unit_cost || 0)
                      const itemTotalCost = Number(item.totalCost || item.total_cost || (itemQty * itemCost))
                      const itemMargin = itemTotalSell - itemTotalCost

                      return (
                        <tr key={item.id} className="hover:bg-slate-50">
                          <td className="py-2 px-3 font-medium text-slate-800">
                            {item.itemName || item.item_name}
                          </td>
                          <td className="py-2 px-3 text-center font-bold text-slate-800 whitespace-nowrap">
                            {fmtNum(itemQty)} {item.unit || 'Unit'}
                          </td>
                          {isMed && (
                            <td className="py-2 px-3 text-right font-medium text-slate-700 whitespace-nowrap">
                              {fmtIDR(itemSell)}
                            </td>
                          )}
                          {isMed && (
                            <td className="py-2 px-3 text-right font-extrabold text-emerald-700 whitespace-nowrap">
                              {fmtIDR(itemTotalSell)}
                            </td>
                          )}
                          <td className="py-2 px-3 text-right font-medium text-slate-600 whitespace-nowrap">
                            {fmtIDR(itemCost)}
                          </td>
                          <td className="py-2 px-3 text-right font-bold text-slate-800 whitespace-nowrap">
                            {fmtIDR(itemTotalCost)}
                          </td>
                          {isMed && (
                            <td className="py-2 px-3 text-right font-bold text-blue-700 whitespace-nowrap">
                              {fmtIDR(itemMargin)}
                            </td>
                          )}
                        </tr>
                      )
                    })}
                    {selectedItems.length === 0 && (
                      <tr>
                        <td colSpan={isMed ? 7 : 4} className="text-center py-6 text-slate-400">
                          Tidak ada rincian item individual di database.
                        </td>
                      </tr>
                    )}
                  </tbody>
                  <tfoot className="bg-slate-50 font-bold border-t border-slate-200">
                    <tr>
                      <td colSpan={2} className="py-2 px-3 text-right text-slate-700">TOTAL:</td>
                      {isMed && (
                        <>
                          <td className="py-2 px-3 text-right font-mono text-emerald-800" colSpan={2}>
                            {fmtIDR(totalSelling)}
                          </td>
                        </>
                      )}
                      <td className="py-2 px-3 text-right font-mono text-slate-800" colSpan={isMed ? 2 : 2}>
                        {fmtIDR(totalHpp)}
                      </td>
                      {isMed && (
                        <td className="py-2 px-3 text-right font-mono text-blue-700">
                          {fmtIDR(grossProfit)}
                        </td>
                      )}
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )
        })()}
      </Modal>

      {/* ═══ Patient Medicine Outflow Modal ═══════════════════════ */}
      <Modal
        open={modal === 'patient_medicine'}
        onClose={() => { if (!isSavingPatientMed) { setModal(null); resetPatientMedForm() } }}
        title={editingPatientOutflow ? "Edit / Revisi Resep Obat Pasien (Tersambung ke Kasir)" : "Pengeluaran Obat Pasien (Apotek/Farmasi)"}
        size="xl"
      >
        <div className="space-y-5">
          {/* Step 1: Filter Tanggal, Select Billing & Outflow Date */}
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-bold text-slate-700 font-sans">1. Tanggal Pemeriksaan</label>
                  {patientVisitFilterDate && (
                    <button
                      type="button"
                      onClick={() => setPatientVisitFilterDate('')}
                      className="text-[10px] text-primary-600 hover:underline font-semibold"
                    >
                      Semua Tanggal
                    </button>
                  )}
                </div>
                <input
                  type="date"
                  value={patientVisitFilterDate}
                  onChange={e => {
                    const d = e.target.value
                    setPatientVisitFilterDate(d)
                    if (d) setPatientMedDate(d)
                  }}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 font-sans bg-white shadow-sm"
                  title="Pilih atau klik tanggal pemeriksaan terlebih dahulu untuk memfilter daftar pasien"
                />
              </div>

              <div className="md:col-span-2 space-y-1.5">
                <label className="block text-xs font-bold text-slate-700 font-sans">2. Pilih Billing Pasien <span className="text-red-500">*</span></label>
                <SearchableSelect
                  value={selectedBillingId}
                  onChange={val => {
                    setSelectedBillingId(val)
                    const b = (billings || []).find(x => x.id === val)
                    if (b && (b.visitDate || b.visit_date)) {
                      const vDate = b.visitDate || b.visit_date
                      setPatientMedDate(vDate)
                      if (!patientVisitFilterDate) setPatientVisitFilterDate(vDate)
                    }
                  }}
                  options={patientBillingOptions}
                  placeholder={patientVisitFilterDate ? `— Billing tanggal ${fmtDate(patientVisitFilterDate)} —` : "— Cari billing pasien (Nama / MRN / No. Invoice) —"}
                  searchPlaceholder="Ketik nama pasien, MRN, atau nomor invoice..."
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700 font-sans">3. Tanggal Keluar Obat <span className="text-red-500">*</span></label>
                <input
                  type="date"
                  value={patientMedDate}
                  onChange={e => setPatientMedDate(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 font-sans bg-emerald-50/50 font-bold shadow-sm"
                  title="Tanggal otomatis sinkron dengan tanggal pemeriksaan pasien (berbasis akrual)"
                  required
                />
              </div>
            </div>
            {patientVisitFilterDate && (
              <p className="text-[11px] text-emerald-700 font-medium">
                ✓ Filter aktif: Pasien pemeriksaan tanggal <strong>{fmtDate(patientVisitFilterDate)}</strong> ({patientBillingOptions.length} pasien ditemukan). Tanggal pengeluaran obat otomatis disesuaikan.
              </p>
            )}
          </div>

          {/* Patient Info Card */}
          {selectedBilling && (
            <div className="rounded-xl border border-emerald-200 bg-gradient-to-r from-emerald-50 to-teal-50 p-4">
              <div className="flex items-center gap-3 mb-3">
                <div className="w-10 h-10 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow">
                  <UserCheck className="w-5 h-5" />
                </div>
                <div>
                  <p className="text-base font-extrabold text-emerald-900 font-sans">
                    {selectedBilling.patientName || selectedBilling.patient_name || 'Pasien'}
                  </p>
                  <p className="text-xs text-emerald-600 font-sans">
                    RM: {selectedBilling.patientMRN || selectedBilling.patientMrn || selectedBilling.patient_mrn || '-'} &bull; {selectedBilling.billingNumber || selectedBilling.billing_number}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3 text-xs text-slate-600">
                <div><span className="font-semibold">Tanggal:</span> {fmtDate(selectedBilling.visitDate || selectedBilling.visit_date)}</div>
                <div><span className="font-semibold">Dokter:</span> {patientBillingOptions.find(o => o.value === selectedBillingId)?.docName || '-'}</div>
                <div><span className="font-semibold">Bayar:</span> {selectedBilling.paymentMethod || selectedBilling.payment_method || 'TUNAI'}</div>
              </div>

              {existingBillingMeds.length > 0 && (
                <div className="mt-3 p-2.5 rounded-lg bg-amber-50 border border-amber-200">
                  <div className="flex items-center gap-1.5 text-amber-700 text-xs font-bold mb-1">
                    <AlertCircle className="w-3.5 h-3.5" /> Obat yang sudah diinput pada billing ini:
                  </div>
                  <ul className="list-disc ml-5 text-xs text-amber-800 space-y-0.5">
                    {existingBillingMeds.map(m => (
                      <li key={m.id}>{m.itemName || m.item_name} × {m.quantity} — {fmtIDR(m.totalPrice || m.total_price || 0)}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Step 2: Medicine Items Table */}
          {selectedBilling && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-800 font-sans">Daftar Obat yang Dikeluarkan</h3>
                <button
                  type="button"
                  onClick={addPatientMedLine}
                  disabled={isSavingPatientMed}
                  className="inline-flex items-center justify-center gap-1 h-8 px-3 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-sm transition-all active:scale-95 disabled:opacity-50 cursor-pointer font-sans"
                >
                  <Plus className="w-3.5 h-3.5" /> Tambah Obat
                </button>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-left border-collapse table-auto">
                  <thead>
                    <tr className="bg-slate-100 border-b border-slate-200 text-[11px] font-bold text-slate-600 uppercase tracking-wider">
                      <th className="py-2.5 px-2.5" style={{ minWidth: '220px' }}>Item Obat / Farmasi</th>
                      <th className="py-2.5 px-2.5 text-center" style={{ width: '80px' }}>Qty</th>
                      <th className="py-2.5 px-2.5 text-right" style={{ width: '120px' }}>Harga Jual</th>
                      <th className="py-2.5 px-2.5 text-right" style={{ width: '120px' }}>Sub Total</th>
                      <th className="py-2.5 px-2.5 text-right" style={{ width: '100px' }}>HPP/Unit</th>
                      <th style={{ width: '40px' }} className="py-2.5 px-1 text-center"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white text-xs">
                    {patientMedItems.map(item => {
                      const avail = item.itemId ? getItemStock(item.itemId) : 0
                      const isOver = item.itemId && item.quantity > avail
                      return (
                        <tr key={item.id} className="hover:bg-slate-50">
                          <td className="py-2 px-2.5">
                            <SearchableSelect
                              value={item.itemId}
                              onChange={val => updatePatientMedLine(item.id, 'itemId', val)}
                              options={pharmacyOptions}
                              placeholder="— Pilih Obat —"
                              hideValue={true}
                              searchPlaceholder="Cari nama obat..."
                            />
                            {item.itemId && (
                              <div className={`flex items-center gap-1 mt-1 text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                                avail > 0 ? 'text-emerald-700 bg-emerald-50' : 'text-red-600 bg-red-50'
                              }`}>
                                <Package className="w-3 h-3" />
                                Stok: <strong>{fmtNum(avail)} {item.unit}</strong>
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-2.5">
                            <input
                              type="number"
                              className={`form-input text-center text-xs py-1 w-20 font-bold ${isOver ? 'border-red-500 text-red-600 bg-red-50 ring-2 ring-red-200' : ''}`}
                              value={item.quantity}
                              min={1}
                              max={avail > 0 ? avail : 1}
                              onChange={e => updatePatientMedLine(item.id, 'quantity', e.target.value)}
                            />
                            {isOver && <p className="text-[10px] text-red-600 font-bold mt-0.5 text-center">Melebihi stok!</p>}
                          </td>
                          <td className="py-2 px-2.5">
                            <input
                              type="number"
                              className="form-input text-right text-xs py-1 w-28 font-semibold"
                              value={item.sellPrice}
                              min={0}
                              onChange={e => updatePatientMedLine(item.id, 'sellPrice', e.target.value)}
                            />
                          </td>
                          <td className="text-right font-sans font-extrabold text-slate-900 text-sm px-2.5">{fmtIDR(item.totalPrice)}</td>
                          <td className="text-right font-sans text-slate-500 text-[11px] px-2.5">{fmtIDR(item.unitCost)}</td>
                          <td className="px-1 text-center">
                            <button type="button" onClick={() => removePatientMedLine(item.id)} className="p-1 text-slate-300 hover:text-red-500">
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-50">
                      <td colSpan={3} className="text-right font-sans font-bold text-slate-700 pr-4 text-sm">Total Harga Jual</td>
                      <td className="text-right font-sans font-extrabold text-primary-700 text-base px-2.5">
                        {fmtIDR(patientMedItems.reduce((s, i) => s + (i.totalPrice || 0), 0))}
                      </td>
                      <td colSpan={2}></td>
                    </tr>
                    <tr className="bg-slate-50/50">
                      <td colSpan={3} className="text-right font-sans text-slate-500 pr-4 text-xs">Total HPP (Cost)</td>
                      <td className="text-right font-sans text-slate-500 text-xs px-2.5">
                        {fmtIDR(patientMedItems.reduce((s, i) => s + (i.totalCost || 0), 0))}
                      </td>
                      <td colSpan={2}></td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              {/* Info Alert */}
              <div className="flex items-start gap-2 p-3 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-800">
                <Stethoscope className="w-4 h-4 text-blue-500 mt-0.5 flex-shrink-0" />
                <div>
                  <p className="font-bold">Integrasi Otomatis dengan Billing Pasien</p>
                  <p className="mt-0.5 text-blue-600">
                    Obat yang disimpan akan otomatis: (1) Menambahkan item obat dan resep ke billing kasir pasien secara real-time, 
                    (2) Memperbarui total tagihan pasien, 
                    (3) Pengurangan stok fisik dan pencatatan HPP di Kartu Stok akan diproses saat pasien melakukan pembayaran (lunas) di kasir.
                  </p>
                </div>
              </div>

              {/* Submit Button */}
              <div className="flex justify-end pt-2">
                <button
                  onClick={handleSavePatientMedicine}
                  disabled={isSavingPatientMed || !selectedBilling || patientMedItems.every(i => !i.itemId)}
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-xl font-bold text-sm text-white shadow-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed font-sans"
                  style={{ background: isSavingPatientMed ? '#9CA3AF' : 'linear-gradient(135deg, #10B981, #047857)' }}
                >
                  {isSavingPatientMed ? (
                    <><span className="animate-spin">⏳</span> Menyimpan...</>
                  ) : editingPatientOutflow ? (
                    <><CheckCircle className="w-4.5 h-4.5" /> Simpan Perubahan & Sinkronkan ke Kasir</>
                  ) : (
                    <><CheckCircle className="w-4.5 h-4.5" /> Simpan & Keluarkan Obat Pasien</>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </Modal>

      {/* ═══ Laporan Pengeluaran Obat Pasien Dibatalkan (Batal Periksa) Modal ═══ */}
      <Modal
        open={modal === 'cancelled_med_report'}
        onClose={() => setModal(null)}
        title="Laporan Pengeluaran Obat Pasien Dibatalkan (Batal Periksa)"
        size="xl"
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            <span className="text-xs text-slate-400">
              Dokumen resmi dilengkapi Kop Surat Klinik, Konfirmasi Status Stok Utuh, Blok Pengesahan &amp; Footer.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-lg text-xs font-semibold text-white bg-amber-500 hover:bg-amber-600 shadow-sm transition-all active:scale-95 cursor-pointer"
                onClick={() => setModal(null)}
              >
                Tutup
              </button>
              <button
                type="button"
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-lg text-xs font-semibold text-white bg-red-600 hover:bg-red-700 shadow-sm transition-all active:scale-95 cursor-pointer"
                onClick={() => {
                  exportCancelledMedicineOutflowPDF({
                    cancelledOutflows: filteredCancelledMedOutflows,
                    periodLabel: cancelMedPeriodLabel,
                    branchName: activeBranch?.entityName || '',
                    appSettings
                  })
                  toast.success('Laporan PDF Obat Batal Periksa berhasil diunduh.')
                }}
              >
                <FileText className="w-3.5 h-3.5" />
                Unduh PDF
              </button>
              <button
                type="button"
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 shadow-sm transition-all active:scale-95 cursor-pointer"
                onClick={() => {
                  exportCancelledMedicineOutflowExcel({
                    cancelledOutflows: filteredCancelledMedOutflows,
                    periodLabel: cancelMedPeriodLabel,
                    branchName: activeBranch?.entityName || '',
                    appSettings
                  })
                  toast.success('Laporan Excel Obat Batal Periksa berhasil diunduh.')
                }}
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Unduh Excel
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          {/* Filter Bar */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="form-label text-xs">Filter Periode</label>
              <select className="form-select text-sm" value={cancelMedFilterType} onChange={e => setCancelMedFilterType(e.target.value)}>
                <option value="ALL">Semua Periode</option>
                <option value="DAILY">Harian / Rentang Tanggal</option>
                <option value="MONTHLY">Bulanan</option>
                <option value="YEARLY">Tahunan</option>
              </select>
            </div>
            {cancelMedFilterType === 'DAILY' && (
              <>
                <div>
                  <label className="form-label text-xs">Tanggal Awal</label>
                  <input type="date" className="form-input text-sm" value={cancelMedStartDate} onChange={e => setCancelMedStartDate(e.target.value)} />
                </div>
                <div>
                  <label className="form-label text-xs">Tanggal Akhir</label>
                  <input type="date" className="form-input text-sm" value={cancelMedEndDate} onChange={e => setCancelMedEndDate(e.target.value)} />
                </div>
              </>
            )}
            {cancelMedFilterType === 'MONTHLY' && (
              <>
                <div>
                  <label className="form-label text-xs">Bulan</label>
                  <select className="form-select text-sm" value={cancelMedMonth} onChange={e => setCancelMedMonth(Number(e.target.value))}>
                    {['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'].map((m, idx) => (
                      <option key={idx} value={idx + 1}>{m}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="form-label text-xs">Tahun</label>
                  <input type="number" className="form-input text-sm" value={cancelMedYear} onChange={e => setCancelMedYear(Number(e.target.value))} />
                </div>
              </>
            )}
            {cancelMedFilterType === 'YEARLY' && (
              <div>
                <label className="form-label text-xs">Tahun</label>
                <input type="number" className="form-input text-sm" value={cancelMedYear} onChange={e => setCancelMedYear(Number(e.target.value))} />
              </div>
            )}
          </div>

          {/* Summary KPIs */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-xl bg-red-50 border border-red-200 p-3">
              <p className="text-xs text-red-700 font-medium">Total Resep Dibatalkan</p>
              <p className="text-xl font-extrabold text-red-800 mt-0.5">{filteredCancelledMedOutflows.length} Resep</p>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
              <p className="text-xs text-slate-600 font-medium">Total Unit Obat Dibatalkan</p>
              <p className="text-xl font-extrabold text-slate-800 tracking-tight font-sans mt-0.5">
                {fmtNum(filteredCancelledMedOutflows.reduce((s, o) => s + (o.items || []).reduce((ss, it) => ss + Number(it.quantity || 0), 0), 0))} Unit
              </p>
            </div>
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3">
              <p className="text-xs text-emerald-700 font-medium">Status Persediaan Apotek</p>
              <p className="text-sm font-bold text-emerald-800 mt-1 flex items-center gap-1">
                <ShieldCheck className="w-4 h-4" /> 100% Tetap di Stok (Tidak Keluar)
              </p>
            </div>
          </div>

          {/* Preview Table */}
          <div className="border border-slate-200 rounded-xl overflow-hidden max-h-80 overflow-y-auto">
            <table className="table-base text-xs">
              <thead className="sticky top-0 bg-slate-100 z-10">
                <tr>
                  <th className="text-center w-10">No</th>
                  <th>No. Outflow</th>
                  <th>Tanggal</th>
                  <th>Pasien &amp; No. Billing</th>
                  <th>Daftar Obat Dibatalkan</th>
                  <th className="text-right">Nilai HPP</th>
                  <th className="text-right">Nilai Jual</th>
                  <th className="text-center">Status Stok</th>
                </tr>
              </thead>
              <tbody>
                {filteredCancelledMedOutflows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="text-center py-10 text-slate-400">
                      Tidak ada pengeluaran obat pasien yang dibatalkan pada periode ini.
                    </td>
                  </tr>
                ) : (
                  filteredCancelledMedOutflows.map((o, idx) => (
                    <tr key={o.id} className="hover:bg-red-50/30">
                      <td className="text-center text-slate-400">{idx + 1}</td>
                      <td className="font-mono font-bold text-primary-700">{o.outflowNumber}</td>
                      <td>{fmtDate(o.outflowDate || o.createdAt)}</td>
                      <td>
                        <div className="font-bold text-slate-800">{o.patientName}</div>
                        <div className="text-[10px] font-mono text-slate-500">
                          {o.billingNumber} {o.patientMRN && o.patientMRN !== '—' ? `• RM: ${o.patientMRN}` : ''}
                        </div>
                      </td>
                      <td>
                        {(o.items || []).length > 0 ? (
                          <div className="space-y-0.5">
                            {o.items.map((it, i) => (
                              <div key={i} className="flex justify-between gap-2">
                                <span>• {it.itemName || it.item_name}</span>
                                <span className="font-mono font-bold">{fmtNum(it.quantity)} {it.unit || 'Unit'}</span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="text-slate-400 italic">—</span>
                        )}
                      </td>
                      <td className="text-right font-mono">{fmtIDR(o.totalValue || 0)}</td>
                      <td className="text-right font-mono font-bold text-red-700">{fmtIDR(o.totalSelling || 0)}</td>
                      <td className="text-center">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                          ✓ Stok Utuh
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </Modal>

      {/* ═══ Modal Filter & Unduh Laporan Pengeluaran Stok (Excel & PDF) ═══ */}
      <Modal
        open={modal === 'export_report'}
        onClose={() => setModal(null)}
        title="Unduh Laporan Pengeluaran Stok (Excel & PDF)"
        size="xl"
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            <span className="text-xs text-slate-400">
              Dokumen laporan dilengkapi Kop Surat Klinik, Ringkasan HPP &amp; Nilai Jual, Rincian Item, dan Blok Tanda Tangan.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-lg text-xs font-semibold text-white bg-amber-500 hover:bg-amber-600 shadow-sm transition-all active:scale-95 cursor-pointer"
                onClick={() => setModal(null)}
              >
                Tutup
              </button>
              <button
                type="button"
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-lg text-xs font-semibold text-white bg-red-600 hover:bg-red-700 shadow-sm transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                disabled={exportFilteredOutflows.length === 0}
                onClick={() => {
                  if (exportFilteredOutflows.length === 0) {
                    toast.error('Tidak ada data yang sesuai filter untuk diunduh.')
                    return
                  }
                  exportStockOutflowPDF({
                    outflows: exportFilteredOutflows,
                    periodLabel: exportPeriodLabel,
                    typeLabel: exportTypeLabel,
                    statusLabel: exportStatusLabel,
                    branchName: activeBranch?.entityName || '',
                    appSettings
                  })
                  toast.success(`Laporan PDF Pengeluaran Stok (${exportFilteredOutflows.length} transaksi) berhasil diunduh.`)
                }}
              >
                <FileText className="w-3.5 h-3.5" />
                Unduh PDF
              </button>
              <button
                type="button"
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-lg text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 shadow-sm transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                disabled={exportFilteredOutflows.length === 0}
                onClick={() => {
                  if (exportFilteredOutflows.length === 0) {
                    toast.error('Tidak ada data yang sesuai filter untuk diunduh.')
                    return
                  }
                  exportStockOutflowExcel({
                    outflows: exportFilteredOutflows,
                    periodLabel: exportPeriodLabel,
                    typeLabel: exportTypeLabel,
                    statusLabel: exportStatusLabel,
                    branchName: activeBranch?.entityName || '',
                    appSettings
                  })
                  toast.success(`Laporan Excel Pengeluaran Stok (${exportFilteredOutflows.length} transaksi) berhasil diunduh.`)
                }}
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Unduh Excel
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          {/* Filter Controls */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                <Filter className="w-3.5 h-3.5 text-primary-600" /> Filter Laporan Pengeluaran Stok
              </p>
              <button
                type="button"
                className="text-xs font-semibold text-primary-600 hover:text-primary-800"
                onClick={() => {
                  setExportPeriodType('ALL')
                  setExportOutflowType('ALL')
                  setExportStatusFilter('ALL')
                  setExportSearch('')
                }}
              >
                Reset Semua Filter
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="form-label text-xs">Filter Periode</label>
                <select className="form-select text-sm" value={exportPeriodType} onChange={e => setExportPeriodType(e.target.value)}>
                  <option value="ALL">Semua Periode</option>
                  <option value="DAILY">Harian / Rentang Tanggal</option>
                  <option value="MONTHLY">Bulanan</option>
                  <option value="YEARLY">Tahunan</option>
                </select>
              </div>

              <div>
                <label className="form-label text-xs">Tipe Pengeluaran</label>
                <select className="form-select text-sm" value={exportOutflowType} onChange={e => setExportOutflowType(e.target.value)}>
                  <option value="ALL">Semua Tipe Pengeluaran</option>
                  <option value="PATIENT_MEDICINE">Pengeluaran Obat Pasien (Apotek)</option>
                  <option value="INTERNAL_ALL">Semua Pemakaian Internal &amp; Non-Pasien</option>
                  <option value="INTERNAL_USE">Pemakaian Internal / Operasional</option>
                  <option value="DONATION">Donasi</option>
                  <option value="SAMPLE">Sampel Gratis</option>
                  <option value="WASTE">Barang Rusak / Terbuang</option>
                  <option value="OTHER">Lainnya</option>
                  <option value="BILLING">Sinkronisasi Billing Kasir</option>
                </select>
              </div>

              <div>
                <label className="form-label text-xs">Status Transaksi</label>
                <select className="form-select text-sm" value={exportStatusFilter} onChange={e => setExportStatusFilter(e.target.value)}>
                  <option value="ALL">Semua Status</option>
                  <option value="ACTIVE">Aktif (Non-Batal)</option>
                  <option value="LUNAS">Lunas di Kasir</option>
                  <option value="BELUM_LUNAS">Belum Lunas di Kasir</option>
                  <option value="POSTED">Posted (Internal)</option>
                  <option value="DRAFT">Draft</option>
                  <option value="CANCELLED">Dibatalkan (Batal Periksa)</option>
                </select>
              </div>
            </div>

            {/* Dynamic Period Sub-filters + Search */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {exportPeriodType === 'DAILY' && (
                <>
                  <div>
                    <label className="form-label text-xs">Tanggal Awal</label>
                    <input type="date" className="form-input text-sm" value={exportStartDate} onChange={e => setExportStartDate(e.target.value)} />
                  </div>
                  <div>
                    <label className="form-label text-xs">Tanggal Akhir</label>
                    <input type="date" className="form-input text-sm" value={exportEndDate} onChange={e => setExportEndDate(e.target.value)} />
                  </div>
                </>
              )}
              {exportPeriodType === 'MONTHLY' && (
                <>
                  <div>
                    <label className="form-label text-xs">Bulan</label>
                    <select className="form-select text-sm" value={exportMonth} onChange={e => setExportMonth(Number(e.target.value))}>
                      {['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'].map((m, idx) => (
                        <option key={idx} value={idx + 1}>{m}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="form-label text-xs">Tahun</label>
                    <input type="number" className="form-input text-sm" value={exportYear} onChange={e => setExportYear(Number(e.target.value))} />
                  </div>
                </>
              )}
              {exportPeriodType === 'YEARLY' && (
                <div>
                  <label className="form-label text-xs">Tahun</label>
                  <input type="number" className="form-input text-sm" value={exportYear} onChange={e => setExportYear(Number(e.target.value))} />
                </div>
              )}
              <div className={exportPeriodType === 'ALL' ? 'md:col-span-3' : (exportPeriodType === 'YEARLY' ? 'md:col-span-2' : 'md:col-span-1')}>
                <label className="form-label text-xs">Filter Kata Kunci (No. Outflow / Pasien / Nama Obat / Dokter)</label>
                <input
                  type="text"
                  className="form-input text-sm"
                  value={exportSearch}
                  onChange={e => setExportSearch(e.target.value)}
                  placeholder="Ketik nama obat, pasien, dokter, atau nomor pengeluaran..."
                />
              </div>
            </div>
          </div>

          {/* Summary Preview KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl bg-blue-50 border border-blue-200 p-3">
              <p className="text-[11px] text-blue-700 font-semibold">Total Transaksi</p>
              <p className="text-lg font-extrabold text-blue-900 mt-0.5">{fmtNum(exportFilteredOutflows.length)} trx</p>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
              <p className="text-[11px] text-slate-600 font-semibold">Total Unit Keluar</p>
              <p className="text-lg font-extrabold text-slate-800 tracking-tight font-sans mt-0.5">
                {fmtNum(exportFilteredOutflows.reduce((s, o) => s + (o.items || []).reduce((ss, it) => ss + Number(it.quantity || 0), 0), 0))} unit
              </p>
            </div>
            <div className="rounded-xl bg-purple-50 border border-purple-200 p-3">
              <p className="text-[11px] text-purple-700 font-semibold">Total Nilai HPP</p>
              <p className="text-lg font-extrabold text-purple-900 tracking-tight font-sans mt-0.5">
                {fmtIDR(exportFilteredOutflows.reduce((s, o) => s + Number(o.totalValue || 0), 0))}
              </p>
            </div>
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3">
              <p className="text-[11px] text-emerald-700 font-semibold">Total Nilai Jual</p>
              <p className="text-lg font-extrabold text-emerald-900 tracking-tight font-sans mt-0.5">
                {fmtIDR(exportFilteredOutflows.reduce((s, o) => s + Number(o.totalSelling || 0), 0))}
              </p>
            </div>
          </div>

          {/* Preview Table */}
          <div className="border border-slate-200 rounded-xl overflow-hidden max-h-72 overflow-y-auto">
            <table className="table-base text-xs">
              <thead className="sticky top-0 bg-slate-100 z-10">
                <tr>
                  <th className="text-center w-10">No</th>
                  <th>No. Outflow</th>
                  <th>Tanggal</th>
                  <th>Tipe</th>
                  <th>Pasien / Keterangan</th>
                  <th>Item Obat &amp; BHP</th>
                  <th className="text-right">Total HPP</th>
                  <th className="text-right">Nilai Jual</th>
                  <th className="text-center">Status</th>
                </tr>
              </thead>
              <tbody>
                {exportFilteredOutflows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="text-center py-10 text-slate-400">
                      Tidak ada data pengeluaran stok yang sesuai filter unduhan.
                    </td>
                  </tr>
                ) : (
                  exportFilteredOutflows.map((o, idx) => (
                    <tr key={`${o.id}-${idx}`} className="hover:bg-slate-50">
                      <td className="text-center text-slate-400">{idx + 1}</td>
                      <td className="font-mono font-bold text-primary-700 whitespace-nowrap">{o.outflowNumber}</td>
                      <td className="whitespace-nowrap">{fmtDate(o.outflowDate || o.createdAt)}</td>
                      <td className="whitespace-nowrap">{o.typeLabel}</td>
                      <td>
                        <div className="font-bold text-slate-800">{o.subject}</div>
                        {o.referenceNo && o.referenceNo !== '—' && o.referenceNo !== o.outflowNumber && (
                          <div className="text-[10px] font-mono text-slate-500">{o.referenceNo}</div>
                        )}
                      </td>
                      <td>
                        {(o.items || []).length > 0 ? (
                          <div className="space-y-0.5">
                            {o.items.map((it, i) => (
                              <div key={i} className="flex justify-between gap-2">
                                <span>• {it.itemName || it.item_name}</span>
                                <span className="font-mono font-bold shrink-0">{fmtNum(it.quantity)} {it.unit || 'Unit'}</span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="text-slate-400 italic">—</span>
                        )}
                      </td>
                      <td className="text-right font-mono whitespace-nowrap">{fmtIDR(o.totalValue || 0)}</td>
                      <td className="text-right font-mono font-bold text-emerald-700 whitespace-nowrap">
                        {o.totalSelling > 0 ? fmtIDR(o.totalSelling) : '—'}
                      </td>
                      <td className="text-center whitespace-nowrap">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          o.effectiveStatusKey === 'CANCELLED'
                            ? 'bg-red-100 text-red-700'
                            : (o.effectiveStatusKey === 'LUNAS' || o.effectiveStatusKey === 'POSTED')
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-amber-100 text-amber-800'
                        }`}>
                          {o.statusLabel}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </Modal>
    </div>
  )
}
