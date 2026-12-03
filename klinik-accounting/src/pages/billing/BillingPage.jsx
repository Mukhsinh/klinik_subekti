import { useState, useMemo, useRef } from 'react'
import { Plus, Eye, CheckCircle, Trash2, Stethoscope, Package, Printer, Pencil, UserCheck, CreditCard, Lock, Info, Pill, XCircle, Search, FileText, FileSpreadsheet } from 'lucide-react'
import { useStore } from '../../store/useStore'
import Modal from '../../components/ui/Modal'
import SearchInput from '../../components/ui/SearchInput'
import Badge, { StatusBadge } from '../../components/ui/Badge'
import SearchableSelect from '../../components/ui/SearchableSelect'
import { exportBillingReceiptPDF, exportCancelledPatientsPDF } from '../../utils/exportPDF'
import { exportCancelledPatientsExcel } from '../../utils/exportExcel'
import { resolveBillingItemCategory, getBillingCategoryBadgeClass } from '../../utils/billingCategory'
import {
  updateBilling, deleteBillingItemsByBilling, insertBillingItems, fetchBillingItems,
  deleteDoctorFeeRecordByBilling, insertDoctorFeeRecord, updateBatchQty,
  insertStockLedger, fetchStockLedger, insertAuditLog, deleteStockOutflowItemByBillingAndItem,
  deleteJournalItemsByEntry, insertJournalItems
} from '../../lib/db'
import {
  fmtIDR, fmtDate, todayISO,
  calcPPh21Doctor, PPN_RATE, paymentMethodLabel,
} from '../../utils/format'
import { getAccountCode } from '../../utils/accountMapping'
import { supabase } from '../../lib/supabase'
import toast from 'react-hot-toast'
import { v4 as uuidv4 } from 'uuid'

const PAYMENT_METHODS = ['TUNAI', 'TRANSFER', 'QRIS', 'BPJS', 'ASURANSI']
const BPJS_RATIO = 0.80

export default function BillingPage() {
  const {
    pharmacyItems, invBatches, billings, billingItems, stockOutflows, stockOutflowItems, doctors, serviceTariffs, branches,
    generateBillingNumber, saveBilling,
    activeBranchId, saveJournalDraft, postJournalEntry, reverseJournal, generateEntryNumber,
    getItemStock, depleteInventoryFIFO, refreshAll, appSettings,
  } = useStore()

  const [modal, setModal] = useState(null)
  const [selected, setSelected] = useState(null)
  const [editingBilling, setEditingBilling] = useState(null)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [patientName, setPatientName] = useState('')
  const [patientMRN, setPatientMRN] = useState('')
  const [selectedDoctor, setSelectedDoctor] = useState(null)
  const [visitDate, setVisitDate] = useState(todayISO())
  const [payMethod, setPayMethod] = useState('TUNAI')
  const [bpjsClaimNo, setBpjsClaimNo] = useState('')
  const [serviceLines, setServiceLines] = useState([])
  const [labLines, setLabLines] = useState([])
  const [pharmacyLines, setPharmacyLines] = useState([])
  const [discount, setDiscount] = useState(0)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const isSubmittingRef = useRef(false)

  // Modal state for add pharmacy item
  const [showAddPharmModal, setShowAddPharmModal] = useState(false)

  const handleAddPharmItem = (item) => {
    // Check if already exists
    if (pharmacyLines.find(l => l.itemId === item.itemId)) {
      toast.error('Obat ini sudah ditambahkan')
      setShowAddPharmModal(false)
      return
    }

    setPharmacyLines(ls => [...ls, { ...item, id: uuidv4() }])
    setShowAddPharmModal(false)
  }

  const [modalItems, setModalItems] = useState([])
  const [loadingItems, setLoadingItems] = useState(false)
  const [patientSuggestField, setPatientSuggestField] = useState(null) // 'name' | 'mrn' | null

  // State filter untuk Laporan Pasien Batal Periksa
  const [cancelFilterType, setCancelFilterType] = useState('ALL')
  const [cancelStartDate, setCancelStartDate] = useState(todayISO())
  const [cancelEndDate, setCancelEndDate] = useState(todayISO())
  const [cancelMonth, setCancelMonth] = useState(new Date().getMonth() + 1)
  const [cancelYear, setCancelYear] = useState(new Date().getFullYear())
  const [cancelDoctor, setCancelDoctor] = useState('ALL')

  const activeBranch = useMemo(
    () => (branches || []).find(b => b.id === activeBranchId) || (branches || [])[0] || null,
    [branches, activeBranchId]
  )

  const cancelledBillingsAll = useMemo(() =>
    (billings || [])
      .filter(b => (b.status || '').toUpperCase() === 'CANCELLED')
      .sort((a, b) => new Date(b.visitDate || b.visit_date || b.createdAt || 0) - new Date(a.visitDate || a.visit_date || a.createdAt || 0)),
    [billings]
  )

  const filteredCancelledBillings = useMemo(() => {
    let list = cancelledBillingsAll
    if (cancelDoctor !== 'ALL') {
      list = list.filter(b =>
        (b.doctorId || b.doctor_id) === cancelDoctor ||
        (b.doctorName || b.doctor_name) === cancelDoctor
      )
    }
    if (cancelFilterType === 'DAILY') {
      if (cancelStartDate && cancelEndDate) {
        list = list.filter(b => {
          const d = b.visitDate || b.visit_date || ''
          return d >= cancelStartDate && d <= cancelEndDate
        })
      } else if (cancelStartDate) {
        list = list.filter(b => (b.visitDate || b.visit_date || '') >= cancelStartDate)
      } else if (cancelEndDate) {
        list = list.filter(b => (b.visitDate || b.visit_date || '') <= cancelEndDate)
      }
    } else if (cancelFilterType === 'MONTHLY') {
      list = list.filter(b => {
        const d = new Date(b.visitDate || b.visit_date)
        return d.getFullYear() === Number(cancelYear) && (d.getMonth() + 1) === Number(cancelMonth)
      })
    } else if (cancelFilterType === 'YEARLY') {
      list = list.filter(b => new Date(b.visitDate || b.visit_date).getFullYear() === Number(cancelYear))
    }
    return list
  }, [cancelledBillingsAll, cancelDoctor, cancelFilterType, cancelStartDate, cancelEndDate, cancelMonth, cancelYear])

  const cancelPeriodLabel = useMemo(() => {
    const MONTHS_ID = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember']
    if (cancelFilterType === 'DAILY') {
      return cancelStartDate === cancelEndDate ? fmtDate(cancelStartDate) : `${fmtDate(cancelStartDate)} s/d ${fmtDate(cancelEndDate)}`
    }
    if (cancelFilterType === 'MONTHLY') return `${MONTHS_ID[Number(cancelMonth) - 1] || cancelMonth} ${cancelYear}`
    if (cancelFilterType === 'YEARLY') return `Tahun ${cancelYear}`
    return 'Semua Periode'
  }, [cancelFilterType, cancelStartDate, cancelEndDate, cancelMonth, cancelYear])

  const cancelDoctorLabel = useMemo(() => {
    if (cancelDoctor === 'ALL') return 'Semua Dokter'
    const doc = (doctors || []).find(d => d.id === cancelDoctor)
    if (doc) return `${doc.title ? doc.title + ' ' : ''}${doc.fullName || doc.full_name || doc.name || ''}`.trim()
    return cancelDoctor
  }, [cancelDoctor, doctors])

  // Database pasien otomatis dari seluruh riwayat pendaftaran/billing
  const patientDatabase = useMemo(() => {
    const map = new Map()
    const sorted = [...(billings || [])].sort(
      (a, b) => new Date(b.visitDate || b.createdAt || 0) - new Date(a.visitDate || a.createdAt || 0)
    )
    sorted.forEach(b => {
      const name = String(b.patientName || b.patient_name || '').trim()
      const mrn = String(b.patientMRN || b.patientMrn || b.patient_mrn || '').trim()
      if (!name && !mrn) return
      const key = mrn ? `mrn:${mrn.toLowerCase()}` : `name:${name.toLowerCase()}`
      const existing = map.get(key)
      if (!existing) {
        map.set(key, {
          key,
          name: name || mrn,
          mrn,
          lastVisit: b.visitDate || b.visit_date || b.createdAt || '',
          visitCount: 1,
          lastPayMethod: b.paymentMethod || b.payment_method || 'TUNAI',
        })
      } else {
        existing.visitCount += 1
        if (!existing.mrn && mrn) existing.mrn = mrn
        if (!existing.name && name) existing.name = name
      }
    })
    return Array.from(map.values())
  }, [billings])

  const patientSuggestions = useMemo(() => {
    if (!patientSuggestField) return []
    const q = (patientSuggestField === 'mrn' ? patientMRN : patientName).trim().toLowerCase()
    if (!q) return patientDatabase.slice(0, 8)
    return patientDatabase
      .filter(p => p.name.toLowerCase().includes(q) || (p.mrn || '').toLowerCase().includes(q))
      .slice(0, 10)
  }, [patientDatabase, patientSuggestField, patientName, patientMRN])

  const handleSelectPatientFromDb = (p) => {
    setPatientName(p.name)
    if (p.mrn) setPatientMRN(p.mrn)
    setPatientSuggestField(null)
  }

  // Petakan pengeluaran obat pasien (/stock-outflow) aktif per billing untuk sinkronisasi otomatis ke /billing
  const outflowPharmByBilling = useMemo(() => {
    const map = new Map()
    ;(stockOutflows || []).forEach(o => {
      const isMed = o.outflowType === 'PATIENT_MEDICINE' || (o.description || '').toLowerCase().includes('obat pasien')
      if (!isMed || o.status === 'CANCELLED') return
      const oItems = (stockOutflowItems || []).filter(oi => (oi.outflowId || oi.outflow_id) === o.id)
      if (oItems.length === 0) return
      const bId = o.billingId || o.billing_id
      const pNo = o.prescriptionNo || o.prescription_no
      const synth = oItems.map(oi => {
        const qty = Number(oi.quantity || 1)
        const unitPrice = Number(oi.sellingPrice ?? oi.selling_price ?? 0)
        return {
          id: `SO-${oi.id}`,
          billingId: bId,
          itemType: 'PHARMACY',
          pharmacyItemId: oi.itemId || oi.item_id,
          itemName: oi.itemName || oi.item_name || 'Obat Farmasi',
          quantity: qty,
          unitPrice,
          totalPrice: Number(oi.subtotalSale ?? oi.subtotal_sale ?? (qty * unitPrice)),
        }
      })
      if (bId) map.set(bId, [...(map.get(bId) || []), ...synth])
      if (pNo && pNo !== '—') map.set(pNo, [...(map.get(pNo) || []), ...synth])
    })
    return map
  }, [stockOutflows, stockOutflowItems])

  const getEffectiveBilling = (b) => {
    if (!b) return b
    const existingItems = (billingItems || []).filter(i => (i.billingId || i.billing_id) === b.id)
    const hasPharm = existingItems.some(i => (i.itemType || i.item_type) === 'PHARMACY')
    const linkedOutItems = outflowPharmByBilling.get(b.id) || outflowPharmByBilling.get(b.billingNumber || b.billing_number) || []

    if (!hasPharm && linkedOutItems.length > 0 && Number(b.subtotalPharmacy ?? b.subtotal_pharmacy ?? 0) === 0) {
      const addPharmSub = linkedOutItems.reduce((s, it) => s + (Number(it.totalPrice) || 0), 0)
      if (addPharmSub > 0) {
        const svcSub = Number(b.subtotalServices ?? b.subtotal_services ?? 0)
        const disc = Number(b.discountAmount ?? b.discount_amount ?? 0)
        const ppn = Math.round(addPharmSub * PPN_RATE)
        const gt = Math.max(0, svcSub + addPharmSub + ppn - disc)
        const method = b.paymentMethod || b.payment_method || 'TUNAI'
        let pPortion = gt
        let iPortion = 0
        if (method === 'BPJS') {
          iPortion = Math.round(gt * BPJS_RATIO)
          pPortion = gt - iPortion
        } else if (method === 'ASURANSI') {
          iPortion = gt
          pPortion = 0
        }
        return {
          ...b,
          subtotalPharmacy: addPharmSub,
          ppnAmount: ppn,
          grandTotal: gt,
          patientPortion: pPortion,
          insurancePortion: iPortion,
        }
      }
    }
    return b
  }

  const handleOpenViewModal = async (b) => {
    const effB = getEffectiveBilling(b)
    setSelected(effB)
    setModal('view')
    setLoadingItems(true)
    try {
      let fetched = await fetchBillingItems([b.id])
      let itemsList = Array.isArray(fetched) && fetched.length > 0
        ? fetched
        : (billingItems || []).filter(i => (i.billingId || i.billing_id) === b.id)

      const hasPharm = itemsList.some(i => (i.itemType || i.item_type) === 'PHARMACY')
      if (!hasPharm) {
        const linkedOut = outflowPharmByBilling.get(b.id) || outflowPharmByBilling.get(b.billingNumber || b.billing_number) || []
        if (linkedOut.length > 0) {
          itemsList = [...itemsList, ...linkedOut]
        }
      }
      setModalItems(itemsList)
    } catch (e) {
      console.warn('Failed to fetch modal billing items:', e)
      const fallback = (billingItems || []).filter(i => (i.billingId || i.billing_id) === b.id)
      const hasPharm = fallback.some(i => (i.itemType || i.item_type) === 'PHARMACY')
      const linkedOut = !hasPharm ? (outflowPharmByBilling.get(b.id) || outflowPharmByBilling.get(b.billingNumber || b.billing_number) || []) : []
      setModalItems([...fallback, ...linkedOut])
    } finally {
      setLoadingItems(false)
    }
  }

  const viewItems = useMemo(() => {
    if (!selected) return []
    if (modalItems.length > 0) return modalItems
    const fromStore = (billingItems || []).filter(i => (i.billingId || i.billing_id) === selected.id)
    const hasPharm = fromStore.some(i => (i.itemType || i.item_type) === 'PHARMACY')
    if (!hasPharm) {
      const linkedOut = outflowPharmByBilling.get(selected.id) || outflowPharmByBilling.get(selected.billingNumber || selected.billing_number) || []
      if (linkedOut.length > 0) return [...fromStore, ...linkedOut]
    }
    return fromStore
  }, [billingItems, selected, modalItems, outflowPharmByBilling])

  const billingNumber = useMemo(() => generateBillingNumber(), [billings])
  const activeDoctors = useMemo(() =>
    (doctors || []).filter(d => d.isActive !== false && d.is_active !== false),
    [doctors]
  )
  const doctorOptions = useMemo(() =>
    activeDoctors.map(d => {
      const dName = d.fullName || d.full_name || d.name || 'Dokter'
      const title = d.title ? `${d.title} ` : ''
      return {
        value: d.id,
        label: `${title}${dName}`.trim(),
        sub: `SIP: ${d.sipNumber || d.sip_number || '—'} | Sp: ${d.specialization || d.specialty || 'Umum'}`
      }
    }),
    [activeDoctors]
  )

  const activeServices = useMemo(() =>
    (serviceTariffs || [])
      .filter(s => (s.isActive !== false && s.is_active !== false) && s.serviceCategory !== 'LABORATORIUM' && s.service_category !== 'LABORATORIUM')
      .sort((a, b) => {
        const codeA = String(a.code || a.service_code || '')
        const codeB = String(b.code || b.service_code || '')
        return codeA.localeCompare(codeB, undefined, { numeric: true, sensitivity: 'base' })
      }),
    [serviceTariffs]
  )
  const serviceOptions = useMemo(() =>
    activeServices.map(s => ({
      value: s.id,
      label: `${s.code || s.service_code || 'SVC'} — ${s.name} (${fmtIDR(s.price || s.tariff || 0)})`,
      price: s.price || s.tariff || 0,
      name: s.name,
      revenueAccountCode: s.revenueAccountCode || s.revenue_account_code || '4-11-001'
    })),
    [activeServices]
  )

  const labServices = useMemo(() =>
    (serviceTariffs || [])
      .filter(s => (s.isActive !== false && s.is_active !== false) && (s.serviceCategory === 'LABORATORIUM' || s.service_category === 'LABORATORIUM' || (s.name || '').toLowerCase().includes('lab')))
      .sort((a, b) => {
        const codeA = String(a.code || a.service_code || '')
        const codeB = String(b.code || b.service_code || '')
        return codeA.localeCompare(codeB, undefined, { numeric: true, sensitivity: 'base' })
      }),
    [serviceTariffs]
  )
  const labOptions = useMemo(() =>
    labServices.map(s => ({
      value: s.id,
      label: `${s.code || s.service_code || 'LAB'} — ${s.name} (${fmtIDR(s.price || s.tariff || 0)})`,
      price: s.price || s.tariff || 0,
      name: s.name,
      revenueAccountCode: s.revenueAccountCode || s.revenue_account_code || '4-12-001'
    })),
    [labServices]
  )

  const pharmacyOptions = useMemo(() =>
    (pharmacyItems || [])
      .filter(i => i.isActive !== false && i.is_active !== false)
      .sort((a, b) => (a.itemName || a.item_name || '').localeCompare(b.itemName || b.item_name || ''))
      .map(i => {
        const stk = (invBatches || []).filter(b => b.itemId === i.id && b.quantityCurrent > 0).reduce((s, b) => s + b.quantityCurrent, 0)
        const catRaw = i.category || i.itemCategory || i.item_category || ''
        let categoryLabel = '📦 Item'
        if (catRaw === 'OBAT_PATEN' || catRaw === 'BRANDED') categoryLabel = '🔵 BRANDED'
        else if (catRaw === 'OBAT_GENERIK' || catRaw === 'GENERIK') categoryLabel = '🟢 GENERIK'
        else if (catRaw === 'BHP' || catRaw === 'BHP_MEDIS') categoryLabel = '🟡 BHP'
        else if (catRaw === 'RUMAH_TANGGA' || catRaw === 'RT') categoryLabel = '🏠 RT'

        const code = i.itemCode || i.skuCode || i.item_code || i.sku_code || 'SKU'
        const name = i.itemName || i.item_name || 'Obat'
        const price = i.sellingPrice || i.selling_price || 0

        return {
          value: i.id,
          label: `${categoryLabel} | ${code} — ${name} | Stok: ${stk}`,
          sub: `Harga: ${fmtIDR(price)}`,
          stock: stk,
          price,
          disabled: stk === 0
        }
      })
      .filter(i => i.stock > 0),
    [pharmacyItems, invBatches]
  )

  const subService = serviceLines.reduce((s, l) => s + (parseFloat(l.qty) || 1) * (parseFloat(l.price) || 0), 0)
  const subLab = labLines.reduce((s, l) => s + (parseFloat(l.qty) || 1) * (parseFloat(l.price) || 0), 0)
  const subPharmacy = pharmacyLines.reduce((s, l) => s + (parseFloat(l.qty) || 0) * (parseFloat(l.price) || 0), 0)

  // Selling price is PPN Exclusive (11% PPN is added on top of pharmacy selling price)
  const ppnAmount = Math.round(subPharmacy * PPN_RATE)
  const maxBeforeDiscount = subService + subLab + subPharmacy + ppnAmount
  const discountAmt = Math.min(Math.max(0, parseFloat(discount) || 0), maxBeforeDiscount)
  const grandTotal = Math.max(0, maxBeforeDiscount - discountAmt)

  const insurancePortion = ['BPJS', 'ASURANSI'].includes(payMethod) ? Math.round(grandTotal * BPJS_RATIO) : 0
  const patientPortion = grandTotal - insurancePortion

  // Doctor fee/commission applies ONLY to examination & procedures performed by doctor (serviceLines), excluding lab and pharmacy
  const feeRate = selectedDoctor ? (Number(selectedDoctor.feePercentage ?? selectedDoctor.fee_percentage) || 70) : 70
  const grossDoctorFee = subService * (feeRate / 100)
  const pph21Calc = calcPPh21Doctor(grossDoctorFee)

  const addSvc = (sId) => {
    const s = activeServices.find(x => x.id === sId)
    if (!s) return
    if (serviceLines.find(l => l.serviceId === s.id)) {
      toast.error('Layanan ini sudah ditambahkan.')
      return
    }
    setServiceLines(ls => [...ls, {
      id: uuidv4(),
      serviceId: s.id,
      name: s.name,
      qty: 1,
      price: s.price,
      revenueAccountCode: s.revenueAccountCode || s.revenue_account_code || getAccountCode('billing_action', appSettings, '4-11-003')
    }])
  }
  const removeSvc = (id) => setServiceLines(ls => ls.filter(l => l.id !== id))

  const addLab = (sId) => {
    const s = labServices.find(x => x.id === sId)
    if (!s) return
    if (labLines.find(l => l.serviceId === s.id)) {
      toast.error('Pemeriksaan lab ini sudah ditambahkan.')
      return
    }
    setLabLines(ls => [...ls, {
      id: uuidv4(),
      serviceId: s.id,
      name: s.name,
      qty: 1,
      price: s.price,
      revenueAccountCode: s.revenueAccountCode || s.revenue_account_code || getAccountCode('billing_lab', appSettings, '4-12-001')
    }])
  }
  const removeLab = (id) => setLabLines(ls => ls.filter(l => l.id !== id))
  const addPharm = () => setPharmacyLines(ls => [...ls, { id: uuidv4(), itemId: '', name: '', qty: 1, price: 0, availableStock: 0 }])
  const removePharm = (id) => setPharmacyLines(ls => ls.filter(l => l.id !== id))
  const setPharm = (id, f, v) => setPharmacyLines(ls => ls.map(l => {
    if (l.id !== id) return l
    const u = { ...l, [f]: v }

    if (f === 'itemId') {
      const it = pharmacyItems.find(i => i.id === v)
      const opt = pharmacyOptions.find(o => o.value === v)
      u.name = it?.itemName || ''
      u.price = it?.sellingPrice || 0
      u.availableStock = opt?.stock || 0 // Store available stock for validation
    }

    if (f === 'qty') {
      const requestedQty = parseInt(v) || 0
      const availableStock = l.availableStock || getItemStock(l.itemId)

      // Show warning if quantity exceeds stock
      if (requestedQty > availableStock) {
        toast.error(`Stok tidak mencukupi! Tersedia: ${availableStock}, Diminta: ${requestedQty}`, {
          duration: 3000,
          icon: '⚠️'
        })
      }
    }

    return u
  }))

  const syncBillingPharmacyOutflow = async ({
    billingId,
    billingNumber,
    patientName,
    doctorName,
    branchId,
    visitDate,
    pharmacyLines,
    status = 'POSTED',
    cogsTotal = 0,
    journalEntryId = null
  }) => {
    const validLines = (pharmacyLines || []).filter(l => l.itemId && (parseInt(l.qty) || 0) > 0)
    if (!billingId) return null

    try {
      const { data: existingOutflows } = await supabase
        .from('stock_outflow_entries')
        .select('*')
        .eq('billing_id', billingId)
        .neq('status', 'CANCELLED')

      const existing = existingOutflows && existingOutflows.length > 0 ? existingOutflows[0] : null
      const transactionIso = visitDate ? (visitDate.includes('T') ? visitDate : `${visitDate}T12:00:00.000Z`) : new Date().toISOString()
      const now = new Date().toISOString()

      if (validLines.length === 0) {
        if (existing) {
          await supabase.from('stock_outflow_items').delete().eq('outflow_id', existing.id)
          await supabase.from('stock_outflow_entries').delete().eq('id', existing.id)
        }
        return null
      }

      const totalSelling = validLines.reduce((sum, l) => sum + ((parseInt(l.qty) || 1) * (parseFloat(l.price) || 0)), 0)
      const outflowId = existing?.id || uuidv4()
      const outNum = existing?.outflow_number || `OUT-MED/${new Date().getFullYear()}${String(new Date().getMonth() + 1).padStart(2, '0')}/${Math.floor(10000 + Math.random() * 90000)}`

      const outflowPayload = {
        branch_id: branchId,
        outflow_number: outNum,
        outflow_date: visitDate || todayISO(),
        outflow_type: 'PATIENT_MEDICINE',
        description: `Pengeluaran Obat Pasien: ${patientName} (No. Billing: ${billingNumber})`,
        total_value: Number(cogsTotal || existing?.total_value || 0),
        total_selling: totalSelling,
        patient_name: patientName,
        prescription_no: billingNumber,
        billing_id: billingId,
        doctor_name: doctorName || '-',
        status: status === 'COMPLETED' ? 'POSTED' : status,
        ...(journalEntryId ? { journal_entry_id: journalEntryId } : {}),
        updated_at: now
      }

      if (existing) {
        await supabase
          .from('stock_outflow_entries')
          .update(outflowPayload)
          .eq('id', existing.id)
      } else {
        await supabase
          .from('stock_outflow_entries')
          .insert({
            id: outflowId,
            ...outflowPayload,
            created_by: 'Kasir / Farmasi',
            created_at: transactionIso
          })
      }

      await supabase.from('stock_outflow_items').delete().eq('outflow_id', outflowId)

      const itemsToInsert = validLines.map(line => {
        const pItem = (pharmacyItems || []).find(p => p.id === line.itemId)
        const qty = parseInt(line.qty) || 1
        const price = parseFloat(line.price) || 0
        const itemBatches = (invBatches || []).filter(
          b => (b.itemId === line.itemId || b.item_id === line.itemId) && Number(b.unitCostPrice ?? b.unit_cost_price ?? 0) > 0
        )
        const batchUnitCost = Number(
          itemBatches.find(b => Number(b.quantityCurrent ?? b.quantity_current ?? 0) > 0)?.unitCostPrice ??
          itemBatches.find(b => Number(b.quantityCurrent ?? b.quantity_current ?? 0) > 0)?.unit_cost_price ??
          itemBatches[0]?.unitCostPrice ??
          itemBatches[0]?.unit_cost_price ??
          0
        )
        const unitCost = batchUnitCost > 0
          ? batchUnitCost
          : Number(pItem?.purchasePrice || pItem?.purchase_price || pItem?.hpp || (price > 0 ? Math.round(price / 1.25) : 0))
        return {
          id: uuidv4(),
          outflow_id: outflowId,
          item_id: line.itemId,
          item_name: line.name || pItem?.itemName || 'Item Obat',
          quantity: qty,
          unit_cost: unitCost,
          total_cost: qty * unitCost,
          selling_price: price,
          subtotal_sale: qty * price,
          unit: pItem?.baseUnit || pItem?.base_unit || 'Unit',
          notes: `Obat Pasien: ${patientName} (${billingNumber})`
        }
      })

      if (itemsToInsert.length > 0) {
        await supabase.from('stock_outflow_items').insert(itemsToInsert)
      }

      return { outflowId, outflowNumber: outNum }
    } catch (err) {
      console.warn('[syncBillingPharmacyOutflow] Notice:', err.message)
      return null
    }
  }

  const resetForm = () => {
    setPatientName(''); setPatientMRN(''); setSelectedDoctor(null)
    setVisitDate(todayISO()); setPayMethod('TUNAI'); setBpjsClaimNo('')
    setServiceLines([]); setLabLines([]); setPharmacyLines([]); setDiscount(0)
  }

  const handleRegisterPatient = async () => {
    if (isSubmittingRef.current || isSubmitting) return
    if (!patientName.trim()) { toast.error('Nama pasien wajib diisi.'); return }
    if (!serviceLines.length && !labLines.length && !pharmacyLines.length) { toast.error('Minimal 1 item layanan, lab, atau farmasi.'); return }

    isSubmittingRef.current = true
    setIsSubmitting(true)
    try {
      // 1. Validasi stok obat jika ada farmasi
      for (const line of pharmacyLines.filter(l => l.itemId)) {
        const requestedQty = parseInt(line.qty) || 0
        if (requestedQty <= 0) {
          toast.error('Jumlah pembelian obat harus lebih besar dari 0.')
          return
        }
        const available = getItemStock(line.itemId)
        if (requestedQty > available) {
          toast.error(`Stok obat "${line.name}" tidak mencukupi. (Tersedia: ${available}, Diminta: ${requestedQty})`)
          return
        }
      }

      const docName = selectedDoctor ? `${selectedDoctor.title || ''} ${selectedDoctor.fullName}`.trim() : ''
      const bId = uuidv4()
      const eId = uuidv4()
      const freshBillingNumber = generateBillingNumber()
      const effectiveBranchId = activeBranchId || 'f265df27-e277-4775-8b1d-5f28e585599a'

      const items = [
        ...serviceLines.map(l => ({
          id: uuidv4(),
          billingId: bId,
          itemType: 'SERVICE',
          itemName: l.name,
          serviceTariffId: l.serviceId || l.id || null,
          quantity: l.qty,
          unitPrice: l.price,
          totalPrice: l.qty * l.price,
          discountPct: 0
        })),
        ...labLines.map(l => ({
          id: uuidv4(),
          billingId: bId,
          itemType: 'LAB',
          itemName: l.name,
          serviceTariffId: l.serviceId || l.id || null,
          quantity: l.qty,
          unitPrice: l.price,
          totalPrice: l.qty * l.price,
          discountPct: 0
        })),
        ...pharmacyLines.filter(l => l.itemId).map(l => ({
          id: uuidv4(),
          billingId: bId,
          itemType: 'PHARMACY',
          itemName: l.name,
          pharmacyItemId: l.itemId,
          quantity: l.qty,
          unitPrice: l.price,
          totalPrice: l.qty * l.price,
          discountPct: 0
        })),
      ]

      // 2. Jurnal Otomatis Piutang Pendapatan (Belum Lunas - Transaksi Pendaftaran Pasien)
      // Pada saat pendaftaran / belum bayar: stok obat belum dikeluarkan fisik dan belum dipotong
      const eNum = generateEntryNumber('BILLING')
      const journalItems = []

      const piutangPasienAcc = getAccountCode('billing_piutang_pasien', appSettings, '1-12-003')
      const bpjsAcc = getAccountCode('billing_piutang_bpjs', appSettings, '1-12-001')
      const insAcc = getAccountCode('billing_piutang_asuransi', appSettings, '1-12-002')
      const ppnAcc = getAccountCode('billing_ppn_output', appSettings, '2-14-001')

      // Sisi Debet: Piutang Pendapatan (Berdasarkan metode klaim/pasien)
      if (payMethod === 'BPJS') {
        if (patientPortion > 0) {
          journalItems.push({
            id: uuidv4(), journalEntryId: eId, accountCode: piutangPasienAcc,
            description: `Piutang Pasien BPJS (Iuran) — ${freshBillingNumber}`,
            debit: patientPortion, credit: 0
          })
        }
        if (insurancePortion > 0) {
          journalItems.push({
            id: uuidv4(), journalEntryId: eId, accountCode: bpjsAcc,
            description: `Piutang Klaim BPJS Kesehatan — ${freshBillingNumber}`,
            debit: insurancePortion, credit: 0
          })
        }
      } else if (payMethod === 'ASURANSI') {
        if (patientPortion > 0) {
          journalItems.push({
            id: uuidv4(), journalEntryId: eId, accountCode: piutangPasienAcc,
            description: `Piutang Pasien Asuransi — ${freshBillingNumber}`,
            debit: patientPortion, credit: 0
          })
        }
        if (insurancePortion > 0) {
          journalItems.push({
            id: uuidv4(), journalEntryId: eId, accountCode: insAcc,
            description: `Piutang Klaim Asuransi Swasta — ${freshBillingNumber}`,
            debit: insurancePortion, credit: 0
          })
        }
      } else {
        // Tagihan Pasien Umum Belum Lunas
        journalItems.push({
          id: uuidv4(), journalEntryId: eId, accountCode: piutangPasienAcc,
          description: `Piutang Pendapatan Pasien Umum (Belum Lunas) — ${freshBillingNumber}`,
          debit: grandTotal, credit: 0
        })
      }

      // Sisi Kredit: Pengakuan Pendapatan Layanan Medis & Lab
      const revenueByAccount = {}
      serviceLines.forEach(l => {
        const defaultActionAcc = getAccountCode('billing_action', appSettings, '4-11-003')
        const accCode = l.revenueAccountCode || defaultActionAcc
        revenueByAccount[accCode] = (revenueByAccount[accCode] || 0) + (l.qty * l.price)
      })
      labLines.forEach(l => {
        const defaultLabAcc = getAccountCode('billing_lab', appSettings, '4-12-001')
        const accCode = l.revenueAccountCode || defaultLabAcc
        revenueByAccount[accCode] = (revenueByAccount[accCode] || 0) + (l.qty * l.price)
      })
      Object.entries(revenueByAccount).forEach(([accCode, amount]) => {
        if (amount > 0) {
          const accDesc = accCode === getAccountCode('billing_action', appSettings, '4-11-003')
            ? 'Pendapatan Tindakan Medis & BHP'
            : accCode === getAccountCode('billing_lab', appSettings, '4-12-001')
              ? 'Pendapatan Laboratorium'
              : 'Pendapatan Konsultasi Dokter'
          journalItems.push({ id: uuidv4(), journalEntryId: eId, accountCode: accCode, description: `${accDesc} — ${freshBillingNumber}`, debit: 0, credit: amount })
        }
      })

      // Sisi Kredit: Pengakuan Pendapatan Farmasi (Obat/BHP)
      const pharmacyRevAccounts = {}
      pharmacyLines.filter(l => l.itemId).forEach(l => {
        const lineVal = (parseFloat(l.qty) || 0) * (parseFloat(l.price) || 0)
        if (lineVal > 0) {
          const item = pharmacyItems.find(p => p.id === l.itemId)
          const isBHP = item?.category === 'BHP' || item?.category === 'PEMAKAIAN BHP' || (item?.itemCode || item?.item_code || '').startsWith('BHP-')
          const isOTC = (item?.category || item?.itemCategory || '').toUpperCase().includes('OTC') || (item?.category || item?.itemCategory || '').toUpperCase().includes('GENERIK') || (item?.category || item?.itemCategory || '').toUpperCase().includes('BEBAS')
          const defaultRev = isBHP
            ? getAccountCode('billing_pharmacy_bhp', appSettings, '4-13-003')
            : isOTC
              ? getAccountCode('billing_pharmacy_otc', appSettings, '4-13-002')
              : getAccountCode('billing_pharmacy_ethical', appSettings, '4-13-001')
          const itemRev = item?.coaRevenueCode || item?.coa_revenue_code
          const revAcc = (itemRev && !['4-13-001', '4-13-002', '4-13-003'].includes(itemRev)) ? itemRev : defaultRev
          pharmacyRevAccounts[revAcc] = (pharmacyRevAccounts[revAcc] || 0) + lineVal
        }
      })
      Object.entries(pharmacyRevAccounts).forEach(([accCode, amount]) => {
        if (amount > 0) {
          const accDesc = accCode === '4-13-003' ? 'Pendapatan Penjualan BHP Medis (DPP)' : accCode === '4-13-002' ? 'Pendapatan Penjualan Obat OTC / Generik (DPP)' : 'Penjualan Obat Etikal (DPP)'
          journalItems.push({ id: uuidv4(), journalEntryId: eId, accountCode: accCode, description: `${accDesc} — ${freshBillingNumber}`, debit: 0, credit: amount })
        }
      })

      // PPN & Diskon
      if (ppnAmount > 0) {
        journalItems.push({ id: uuidv4(), journalEntryId: eId, accountCode: ppnAcc, description: `Utang PPN 11% — ${freshBillingNumber}`, debit: 0, credit: ppnAmount })
      }
      if (discountAmt > 0) {
        const discountAcc = getAccountCode('billing_discount', appSettings, '4-14-001')
        journalItems.push({ id: uuidv4(), journalEntryId: eId, accountCode: discountAcc, description: `Potongan / Diskon Penjualan — ${freshBillingNumber}`, debit: discountAmt, credit: 0 })
      }


      const td = journalItems.reduce((s, i) => s + (i.debit || 0), 0)
      const tc = journalItems.reduce((s, i) => s + (i.credit || 0), 0)

      await saveJournalDraft({
        id: eId,
        branchId: effectiveBranchId,
        entryNumber: eNum,
        transactionDate: visitDate,
        description: `Piutang Billing Pasien ${patientName} — ${freshBillingNumber}`,
        entryType: 'BILLING',
        totalDebit: td,
        totalCredit: tc
      }, journalItems)
      await postJournalEntry(eId, 'System-Billing')

      const billing = {
        id: bId,
        branchId: effectiveBranchId,
        billingNumber: freshBillingNumber,
        patientName,
        patientMRN,
        doctorId: selectedDoctor?.id || null,
        doctorName: docName,
        visitDate,
        paymentMethod: payMethod,
        bpjsClaimNumber: bpjsClaimNo,
        subtotalDoctorServices: subService,
        subtotalLab: subLab,
        subtotalServices: subService + subLab,
        subtotalPharmacy: subPharmacy,
        discountAmount: discountAmt,
        ppnAmount,
        grandTotal,
        patientPortion,
        insurancePortion,
        status: 'UNPAID',
        createdBy: 'Pendaftaran / Kasir',
        journalEntryId: eId,
      }

      const savedBilling = await saveBilling(billing, items)

      // Sinkronkan pengeluaran resep obat pasien ke modul Farmasi (stock_outflow_entries)
      if (pharmacyLines.some(l => l.itemId && (parseInt(l.qty) || 0) > 0)) {
        await syncBillingPharmacyOutflow({
          billingId: bId,
          billingNumber: freshBillingNumber,
          patientName,
          doctorName: docName,
          branchId: effectiveBranchId,
          visitDate,
          pharmacyLines,
          status: 'POSTED',
          cogsTotal: 0
        })
      }

      await refreshAll()
      const finalNum = savedBilling?.billingNumber || freshBillingNumber
      toast.success(`Pendaftaran ${finalNum} (${patientName}) berhasil disimpan. Status: BELUM LUNAS. Piutang pendapatan dicatat ke jurnal.`)
      setModal(null)
      resetForm()
    } catch (err) {
      console.error('[handleRegisterPatient] Error:', err)
      toast.error(`Gagal menyimpan pendaftaran: ${err.message}`)
    } finally {
      isSubmittingRef.current = false
      setIsSubmitting(false)
    }
  }

  const handleCheckout = async () => {
    if (isSubmittingRef.current || isSubmitting) return
    if (!patientName.trim()) { toast.error('Nama pasien wajib diisi.'); return }
    if (!serviceLines.length && !labLines.length && !pharmacyLines.length) { toast.error('Minimal 1 item layanan, lab, atau farmasi.'); return }

    isSubmittingRef.current = true
    setIsSubmitting(true)
    try {
      // Validation: check stock limit for each pharmacy item
      for (const line of pharmacyLines.filter(l => l.itemId)) {
        const requestedQty = parseInt(line.qty) || 0
        if (requestedQty <= 0) {
          toast.error('Jumlah pembelian obat harus lebih besar dari 0.')
          return
        }
        const available = getItemStock(line.itemId)
        if (requestedQty > available) {
          toast.error(`Stok obat "${line.name}" tidak mencukupi. (Tersedia: ${available}, Diminta: ${requestedQty})`)
          return
        }
      }

      const docName = selectedDoctor ? `${selectedDoctor.title || ''} ${selectedDoctor.fullName}`.trim() : ''
      const bId = uuidv4()
      const eId = uuidv4()
      const freshBillingNumber = generateBillingNumber()
      const effectiveBranchId = activeBranchId || 'f265df27-e277-4775-8b1d-5f28e585599a'
      const items = [
        ...serviceLines.map(l => ({ id: uuidv4(), billingId: bId, itemType: 'SERVICE', itemName: l.name, serviceTariffId: l.serviceId || l.id || null, quantity: l.qty, unitPrice: l.price, totalPrice: l.qty * l.price, discountPct: 0 })),
        ...labLines.map(l => ({ id: uuidv4(), billingId: bId, itemType: 'LAB', itemName: l.name, serviceTariffId: l.serviceId || l.id || null, quantity: l.qty, unitPrice: l.price, totalPrice: l.qty * l.price, discountPct: 0 })),
        ...pharmacyLines.filter(l => l.itemId).map(l => ({ id: uuidv4(), billingId: bId, itemType: 'PHARMACY', itemName: l.name, pharmacyItemId: l.itemId, quantity: l.qty, unitPrice: l.price, totalPrice: l.qty * l.price, discountPct: 0 })),
      ]
      const billing = {
        id: bId, branchId: effectiveBranchId, billingNumber: freshBillingNumber, patientName, patientMRN,
        doctorId: selectedDoctor?.id || null, doctorName: docName,
        visitDate, paymentMethod: payMethod, bpjsClaimNumber: bpjsClaimNo,
        subtotalDoctorServices: subService,
        subtotalLab: subLab,
        subtotalServices: subService + subLab,
        subtotalPharmacy: subPharmacy,
        discountAmount: discountAmt, ppnAmount, grandTotal, patientPortion, insurancePortion,
        status: 'PAID', createdBy: 'Kasir',
        journalEntryId: eId,
      }

      // Consolidate HPP / COGS journal entries and deplete stock with visitDate
      const hppDebits = {}
      const hppCredits = {}

      try {
        for (const line of pharmacyLines.filter(l => l.itemId)) {
          const qtyToDeplete = parseInt(line.qty) || 0
          const cogsDetails = await depleteInventoryFIFO(line.itemId, qtyToDeplete, freshBillingNumber, effectiveBranchId, visitDate)
          cogsDetails.forEach(d => {
            const val = d.qty * d.unitCostPrice
            if (val > 0) {
              hppDebits[d.coaCOGSCode] = (hppDebits[d.coaCOGSCode] || 0) + val
              hppCredits[d.coaInventoryCode] = (hppCredits[d.coaInventoryCode] || 0) + val
            }
          })
        }
      } catch (err) {
        isSubmittingRef.current = false
        setIsSubmitting(false)
        toast.error(err.message)
        return
      }

      // JURNAL 1: PENGAKUAN PENDAPATAN & PIUTANG (BILLING)
      const eNum = generateEntryNumber('BILLING')
      const journalItems = []

      const piutangPasienAcc = getAccountCode('billing_piutang_pasien', appSettings, '1-12-003')
      const bpjsAcc = getAccountCode('billing_piutang_bpjs', appSettings, '1-12-001')
      const insAcc = getAccountCode('billing_piutang_asuransi', appSettings, '1-12-002')
      const ppnAcc = getAccountCode('billing_ppn_output', appSettings, '2-14-001')

      if (payMethod === 'BPJS') {
        if (patientPortion > 0) {
          journalItems.push({ id: uuidv4(), journalEntryId: eId, accountCode: piutangPasienAcc, description: `Piutang Pasien BPJS — ${freshBillingNumber}`, debit: patientPortion, credit: 0 })
        }
        if (insurancePortion > 0) {
          journalItems.push({ id: uuidv4(), journalEntryId: eId, accountCode: bpjsAcc, description: `Piutang BPJS — ${freshBillingNumber}`, debit: insurancePortion, credit: 0 })
        }
      } else if (payMethod === 'ASURANSI') {
        if (patientPortion > 0) {
          journalItems.push({ id: uuidv4(), journalEntryId: eId, accountCode: piutangPasienAcc, description: `Piutang Pasien Asuransi — ${freshBillingNumber}`, debit: patientPortion, credit: 0 })
        }
        if (insurancePortion > 0) {
          journalItems.push({ id: uuidv4(), journalEntryId: eId, accountCode: insAcc, description: `Piutang Asuransi — ${freshBillingNumber}`, debit: insurancePortion, credit: 0 })
        }
      } else {
        journalItems.push({ id: uuidv4(), journalEntryId: eId, accountCode: piutangPasienAcc, description: `Piutang Pasien Umum — ${freshBillingNumber}`, debit: grandTotal, credit: 0 })
      }

      // Group revenue by account code from service tariff
      const revenueByAccount = {}
      serviceLines.forEach(l => {
        const defaultActionAcc = getAccountCode('billing_action', appSettings, '4-11-003')
        const accCode = l.revenueAccountCode || defaultActionAcc
        revenueByAccount[accCode] = (revenueByAccount[accCode] || 0) + (l.qty * l.price)
      })
      labLines.forEach(l => {
        const defaultLabAcc = getAccountCode('billing_lab', appSettings, '4-12-001')
        const accCode = l.revenueAccountCode || defaultLabAcc
        revenueByAccount[accCode] = (revenueByAccount[accCode] || 0) + (l.qty * l.price)
      })

      // Add revenue entries
      Object.entries(revenueByAccount).forEach(([accCode, amount]) => {
        if (amount > 0) {
          const accDesc = accCode === getAccountCode('billing_action', appSettings, '4-11-003') ? 'Pendapatan Tindakan Medis & BHP' : accCode === getAccountCode('billing_lab', appSettings, '4-12-001') ? 'Pendapatan Laboratorium' : 'Pendapatan Konsultasi Dokter'
          journalItems.push({ id: uuidv4(), journalEntryId: eId, accountCode: accCode, description: `${accDesc} — ${freshBillingNumber}`, debit: 0, credit: amount })
        }
      })

      // Group pharmacy revenue by item master COA revenue account (DPP = selling price)
      const pharmacyRevAccounts = {}
      pharmacyLines.filter(l => l.itemId).forEach(l => {
        const lineVal = (parseFloat(l.qty) || 0) * (parseFloat(l.price) || 0)
        if (lineVal > 0) {
          const item = pharmacyItems.find(p => p.id === l.itemId)
          const isBHP = item?.category === 'BHP' || item?.category === 'PEMAKAIAN BHP' || (item?.itemCode || item?.item_code || '').startsWith('BHP-')
          const isOTC = (item?.category || item?.itemCategory || '').toUpperCase().includes('OTC') || (item?.category || item?.itemCategory || '').toUpperCase().includes('GENERIK') || (item?.category || item?.itemCategory || '').toUpperCase().includes('BEBAS')
          const defaultRev = isBHP
            ? getAccountCode('billing_pharmacy_bhp', appSettings, '4-13-003')
            : isOTC
              ? getAccountCode('billing_pharmacy_otc', appSettings, '4-13-002')
              : getAccountCode('billing_pharmacy_ethical', appSettings, '4-13-001')
          const itemRev = item?.coaRevenueCode || item?.coa_revenue_code
          const revAcc = (itemRev && !['4-13-001', '4-13-002', '4-13-003'].includes(itemRev)) ? itemRev : defaultRev
          const dppLine = lineVal
          pharmacyRevAccounts[revAcc] = (pharmacyRevAccounts[revAcc] || 0) + dppLine
        }
      })

      Object.entries(pharmacyRevAccounts).forEach(([accCode, amount]) => {
        if (amount > 0) {
          const accDesc = accCode === '4-13-003' ? 'Pendapatan Penjualan BHP Medis (DPP)' : accCode === '4-13-002' ? 'Pendapatan Penjualan Obat OTC / Generik (DPP)' : 'Penjualan Obat Etikal (DPP)'
          journalItems.push({ id: uuidv4(), journalEntryId: eId, accountCode: accCode, description: `${accDesc} — ${freshBillingNumber}`, debit: 0, credit: amount })
        }
      })

      if (ppnAmount > 0) journalItems.push({ id: uuidv4(), journalEntryId: eId, accountCode: ppnAcc, description: `Utang PPN 11% — ${freshBillingNumber}`, debit: 0, credit: ppnAmount })
      if (discountAmt > 0) {
        const discountAcc = getAccountCode('billing_discount', appSettings, '4-14-001')
        journalItems.push({ id: uuidv4(), journalEntryId: eId, accountCode: discountAcc, description: `Potongan / Diskon Penjualan — ${freshBillingNumber}`, debit: discountAmt, credit: 0 })
      }

      const td = journalItems.reduce((s, i) => s + (i.debit || 0), 0)
      const tc = journalItems.reduce((s, i) => s + (i.credit || 0), 0)

      await saveJournalDraft({ id: eId, branchId: effectiveBranchId, entryNumber: eNum, transactionDate: visitDate, description: `Billing ${patientName} — ${freshBillingNumber}`, entryType: 'BILLING', totalDebit: td, totalCredit: tc }, journalItems)
      const savedBilling = await saveBilling(billing, items)
      await postJournalEntry(eId, 'System-Billing')

      // JURNAL 2: PEMBAYARAN KASIR
      // Debet: Kas/Bank, Kredit: Piutang Pasien
      // Debet: Beban JP Dokter, Kredit: Hutang JP Dokter (& Utang PPh 21)
      // Debet: HPP Penjualan Obat, Kredit: Persediaan Obat
      const payJournalId = uuidv4()
      const payEntryNum = generateEntryNumber('BILLING')
      const payJournalItems = []

      const cashAcc = getAccountCode('billing_cash', appSettings, '1-11-002')
      const transferAcc = getAccountCode('billing_transfer', appSettings, '1-11-005')
      const qrisAcc = getAccountCode('billing_qris', appSettings, '1-11-004')
      const pph21Acc = getAccountCode('billing_pph21_payable', appSettings, '2-13-001')
      const docFeePayableAcc = getAccountCode('billing_doctor_fee_payable', appSettings, '2-12-003')
      const docFeeAcc = getAccountCode('billing_doctor_fee', appSettings, '6-12-001')

      const paymentAssetAcc = payMethod === 'TRANSFER' ? transferAcc : payMethod === 'QRIS' ? qrisAcc : cashAcc

      if (['TUNAI', 'QRIS', 'TRANSFER', 'MIXED'].includes(payMethod)) {
        payJournalItems.push({ id: uuidv4(), journalEntryId: payJournalId, accountCode: paymentAssetAcc, description: `Penerimaan Kasir (${payMethod}) — ${freshBillingNumber}`, debit: grandTotal, credit: 0 })
        payJournalItems.push({ id: uuidv4(), journalEntryId: payJournalId, accountCode: piutangPasienAcc, description: `Pelunasan Piutang Pasien Umum — ${freshBillingNumber}`, debit: 0, credit: grandTotal })
      } else if (payMethod === 'BPJS') {
        if (patientPortion > 0) {
          payJournalItems.push({ id: uuidv4(), journalEntryId: payJournalId, accountCode: cashAcc, description: `Bayar Pasien BPJS — ${freshBillingNumber}`, debit: patientPortion, credit: 0 })
          payJournalItems.push({ id: uuidv4(), journalEntryId: payJournalId, accountCode: piutangPasienAcc, description: `Pelunasan Piutang Pasien BPJS — ${freshBillingNumber}`, debit: 0, credit: patientPortion })
        }
      } else {
        if (patientPortion > 0) {
          payJournalItems.push({ id: uuidv4(), journalEntryId: payJournalId, accountCode: cashAcc, description: `Bayar Pasien Asuransi — ${freshBillingNumber}`, debit: patientPortion, credit: 0 })
          payJournalItems.push({ id: uuidv4(), journalEntryId: payJournalId, accountCode: piutangPasienAcc, description: `Pelunasan Piutang Pasien Asuransi — ${freshBillingNumber}`, debit: 0, credit: patientPortion })
        }
      }

      if (grossDoctorFee > 0 && selectedDoctor) {
        payJournalItems.push({ id: uuidv4(), journalEntryId: payJournalId, accountCode: docFeeAcc, description: `Beban Jasa Medis (JP) ${docName} — ${freshBillingNumber}`, debit: grossDoctorFee, credit: 0 })
        if (pph21Calc.pph21Amount > 0) {
          payJournalItems.push({ id: uuidv4(), journalEntryId: payJournalId, accountCode: pph21Acc, description: `Utang PPh 21 ${docName} — ${freshBillingNumber}`, debit: 0, credit: pph21Calc.pph21Amount })
        }
        payJournalItems.push({ id: uuidv4(), journalEntryId: payJournalId, accountCode: docFeePayableAcc, description: `Hutang Jasa Medis (JP) Net ${docName} — ${freshBillingNumber}`, debit: 0, credit: pph21Calc.netToDoctor })
      }

      const tdPay = payJournalItems.reduce((s, i) => s + (i.debit || 0), 0)
      const tcPay = payJournalItems.reduce((s, i) => s + (i.credit || 0), 0)

      if (payJournalItems.length > 0 && tdPay > 0) {
        await saveJournalDraft({ id: payJournalId, branchId: effectiveBranchId, entryNumber: payEntryNum, transactionDate: visitDate, description: `Pembayaran Kasir ${patientName} — ${freshBillingNumber}`, entryType: 'BILLING', totalDebit: tdPay, totalCredit: tcPay }, payJournalItems)
        await postJournalEntry(payJournalId, 'System-Billing')
      }

      // JURNAL 3: HPP & PENGELUARAN OBAT FARMASI (COGS FIFO — Jurnal Otomatis Tersendiri sesuai /coa)
      let hppJournalId = null
      const hppJournalItems = []
      Object.entries(hppDebits).forEach(([coaCode, val]) => {
        if (val > 0) {
          hppJournalItems.push({ id: uuidv4(), journalEntryId: 'PENDING', accountCode: coaCode, description: `HPP Penjualan Obat — ${freshBillingNumber}`, debit: val, credit: 0 })
        }
      })
      Object.entries(hppCredits).forEach(([coaCode, val]) => {
        if (val > 0) {
          hppJournalItems.push({ id: uuidv4(), journalEntryId: 'PENDING', accountCode: coaCode, description: `Persediaan Obat Terjual — ${freshBillingNumber}`, debit: 0, credit: val })
        }
      })
      const tdHpp = hppJournalItems.reduce((s, i) => s + (i.debit || 0), 0)
      const tcHpp = hppJournalItems.reduce((s, i) => s + (i.credit || 0), 0)
      if (hppJournalItems.length > 0 && tdHpp > 0) {
        hppJournalId = uuidv4()
        const hppEntryNum = generateEntryNumber('HPP')
        const finalHppItems = hppJournalItems.map(it => ({ ...it, journalEntryId: hppJournalId }))
        await saveJournalDraft({
          id: hppJournalId,
          branchId: effectiveBranchId,
          entryNumber: hppEntryNum,
          transactionDate: visitDate,
          description: `HPP & Pengeluaran Obat Pasien ${patientName} — ${freshBillingNumber}`,
          entryType: 'STOCK_OUTFLOW',
          totalDebit: tdHpp,
          totalCredit: tcHpp
        }, finalHppItems)
        await postJournalEntry(hppJournalId, 'System-Farmasi')
      }

      // Record doctor fee and PPh21 to doctor_fee_records
      if (selectedDoctor && grossDoctorFee > 0) {
        try {
          await insertDoctorFeeRecord({
            id: uuidv4(),
            billingId: bId,
            doctorId: selectedDoctor.id,
            doctorName: docName,
            doctorNpwp: selectedDoctor.npwp || selectedDoctor.doctor_npwp || '',
            grossJasaMedis: grossDoctorFee,
            dppAmount: pph21Calc.dpp,
            taxRate: pph21Calc.rate * 100,
            pph21Amount: pph21Calc.pph21Amount,
            netToDoctor: pph21Calc.netToDoctor,
            cumulativeGrossYtd: 0,
            journalEntryId: eId,
            createdAt: new Date().toISOString()
          })
        } catch (dfErr) {
          console.warn('[handleCheckout] Doctor fee record insert error:', dfErr.message)
        }
      }

      // Integrasikan pengeluaran obat pasien langsung ke modul Farmasi (/stock-outflow)
      if (pharmacyLines.some(l => l.itemId && (parseInt(l.qty) || 0) > 0)) {
        const totalMedHpp = Object.values(hppDebits).reduce((a, b) => a + b, 0)
        await syncBillingPharmacyOutflow({
          billingId: bId,
          billingNumber: freshBillingNumber,
          patientName,
          doctorName: docName,
          branchId: effectiveBranchId,
          visitDate,
          pharmacyLines,
          status: 'POSTED',
          cogsTotal: totalMedHpp,
          journalEntryId: hppJournalId
        })
      }

      await refreshAll()
      toast.success(`Billing ${savedBilling?.billingNumber || freshBillingNumber} berhasil. Jurnal diposting.`)
      setModal(null); resetForm()
    } catch (err) {
      console.error('[handleCheckout] Error:', err.message)
      toast.error(`Gagal menyimpan billing: ${err.message}`)
    } finally {
      isSubmittingRef.current = false
      setIsSubmitting(false)
    }
  }

  const handlePrintReceipt = async (b) => {
    const effB = getEffectiveBilling(b)
    let bItems = []
    try {
      const fetched = await fetchBillingItems([b.id])
      if (fetched && fetched.length > 0) bItems = fetched
    } catch (e) {
      console.warn('Could not fetch billing items for PDF:', e)
    }
    if (bItems.length === 0) {
      bItems = (billingItems || []).filter(i => (i.billingId || i.billing_id) === b.id)
    }
    const hasPharm = bItems.some(i => (i.itemType || i.item_type) === 'PHARMACY')
    if (!hasPharm) {
      const linkedOut = outflowPharmByBilling.get(b.id) || outflowPharmByBilling.get(b.billingNumber || b.billing_number) || []
      if (linkedOut.length > 0) bItems = [...bItems, ...linkedOut]
    }
    exportBillingReceiptPDF(effB, bItems, appSettings, { serviceTariffs, pharmacyItems })
  }

  // ── Handler Batal Periksa (tetap tercatat di riwayat dengan status CANCELLED / Batal Periksa) ──
  const handleCancelExam = async (b) => {
    if (!b) return
    const st = (b.status || '').toUpperCase()
    if (st === 'PAID') {
      toast.error('Billing sudah berstatus LUNAS dan tidak dapat dibatalkan.')
      return
    }
    if (st === 'CANCELLED') {
      toast.error('Pendaftaran pasien ini sudah berstatus Batal Periksa.')
      return
    }
    if (!window.confirm(`Yakin ingin membatalkan pemeriksaan untuk pasien "${b.patientName}" (${b.billingNumber})? Data akan tetap muncul di riwayat dengan status "Batal Periksa".`)) {
      return
    }

    setIsSubmitting(true)
    try {
      const nowIso = new Date().toISOString()

      // 1. Tandai pengeluaran obat pasien (unpaid) yang terhubung ke pendaftaran ini sebagai CANCELLED (JANGAN DIHAPUS!)
      //    agar tetap tercatat sebagai riwayat/notifikasi di /stock-outflow & dapat diunduh laporannya.
      //    Sekaligus pastikan 100% tidak ada stok fisik yang terpotong/hilang (restok defensif bila ada mutasi legacy).
      const { data: linkedOutflows } = await supabase
        .from('stock_outflow_entries')
        .select('id, outflow_number, description')
        .eq('billing_id', b.id)

      const outIds = (linkedOutflows || []).map(o => o.id)
      const outNumbers = (linkedOutflows || []).map(o => o.outflow_number).filter(Boolean)

      // 1a. Cek defensif stock_ledger_cards: pastikan tidak ada pemotongan stok fisik yang tersisa untuk billing belum lunas ini
      const ledgerChecks = []
      if (outIds.length > 0) {
        ledgerChecks.push(
          supabase.from('stock_ledger_cards').select('id, batch_id, quantity_out').in('reference_id', outIds).gt('quantity_out', 0)
        )
      }
      if (outNumbers.length > 0) {
        ledgerChecks.push(
          supabase.from('stock_ledger_cards').select('id, batch_id, quantity_out').in('reference_number', outNumbers).gt('quantity_out', 0)
        )
      }
      if (b.billingNumber) {
        ledgerChecks.push(
          supabase.from('stock_ledger_cards').select('id, batch_id, quantity_out').eq('reference_number', b.billingNumber).gt('quantity_out', 0)
        )
      }
      if (ledgerChecks.length > 0) {
        const ledgerResults = await Promise.all(ledgerChecks)
        const ledgerToRollback = new Map()
        for (const res of ledgerResults) {
          for (const row of (res.data || [])) {
            ledgerToRollback.set(row.id, row)
          }
        }
        if (ledgerToRollback.size > 0) {
          const restoreByBatch = {}
          const ledgerIds = []
          for (const row of ledgerToRollback.values()) {
            ledgerIds.push(row.id)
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
          await supabase.from('stock_ledger_cards').delete().in('id', ledgerIds)
        }
      }

      // 1b. Update status stock_outflow_entries menjadi CANCELLED (item tetap disimpan untuk audit & laporan farmasi)
      if (linkedOutflows && linkedOutflows.length > 0) {
        for (const lo of linkedOutflows) {
          const baseDesc = (lo.description || `Pengeluaran Obat Pasien: ${b.patientName} (No. Billing: ${b.billingNumber})`)
            .replace(/\s*\[DIBATALKAN KASIR[^\]]*\]/gi, '')
            .trim()
          await supabase
            .from('stock_outflow_entries')
            .update({
              status: 'CANCELLED',
              description: `${baseDesc} [DIBATALKAN KASIR — BATAL PERIKSA]`,
              updated_at: nowIso
            })
            .eq('id', lo.id)
        }
      }

      // 2. Balikkan jurnal piutang pendaftaran (jika ada jurnal POSTED dari pendaftaran)
      const jId = b.journalEntryId || b.journal_entry_id
      if (jId && typeof reverseJournal === 'function') {
        try {
          await reverseJournal(jId, 'Kasir', `Batal Periksa — ${b.billingNumber} (${b.patientName})`, b.visitDate || b.visit_date || null)
        } catch (revErr) {
          console.warn('[handleCancelExam] Reverse journal notice:', revErr?.message)
        }
      }

      // 3. Perbarui status billing menjadi CANCELLED (Batal Periksa) agar tetap muncul di riwayat
      await updateBilling(b.id, {
        status: 'CANCELLED',
        updated_at: nowIso
      })

      await insertAuditLog({
        id: uuidv4(),
        user_id: 'system',
        user_name: 'Kasir',
        user_role: 'system',
        action: 'CANCEL_BILLING',
        module: 'BILLING',
        detail: `Batal Periksa untuk billing ${b.billingNumber} (${b.patientName}). Status: CANCELLED`,
        created_at: nowIso
      })

      await refreshAll()
      toast.success(`Pendaftaran pasien "${b.patientName}" (${b.billingNumber}) telah dibatalkan (Status: Batal Periksa).`)
      if (modal === 'edit') {
        setModal(null)
        setEditingBilling(null)
        resetForm()
      }
    } catch (err) {
      console.error('[handleCancelExam] Error:', err)
      toast.error(`Gagal membatalkan pemeriksaan: ${err.message}`)
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleOpenEditModal = async (b) => {
    const st = (b?.status || '').toUpperCase()
    if (st === 'PAID') {
      toast.error('Billing sudah berstatus LUNAS dan tidak dapat diedit.')
      return
    }
    if (st === 'CANCELLED') {
      toast.error('Pendaftaran ini sudah berstatus Batal Periksa dan tidak dapat diedit.')
      return
    }
    setEditingBilling(b)
    // Selalu ambil billing_items terbaru dari Supabase agar obat yang baru diinput dari /stock-outflow tidak tertimpa cache lama
    let bItems = []
    try {
      const fetched = await fetchBillingItems([b.id])
      if (Array.isArray(fetched) && fetched.length > 0) {
        bItems = fetched
      }
    } catch (e) {
      console.warn('Could not fetch fresh billing items for edit:', e)
    }
    if (bItems.length === 0) {
      bItems = (billingItems || []).filter(i => (i.billingId || i.billing_id) === b.id)
    }

    // Jika billing_items belum memiliki item PHARMACY, cek stock_outflow_entries/items aktif untuk billing ini sebagai sinkronisasi
    const hasPharmInBilling = bItems.some(i => (i.itemType || i.item_type) === 'PHARMACY')
    if (!hasPharmInBilling) {
      try {
        const { data: activeOutflows } = await supabase
          .from('stock_outflow_entries')
          .select('id')
          .eq('billing_id', b.id)
          .neq('status', 'CANCELLED')

        const outIds = (activeOutflows || []).map(o => o.id)
        if (outIds.length > 0) {
          const { data: outItems } = await supabase
            .from('stock_outflow_items')
            .select('*')
            .in('outflow_id', outIds)

          if (Array.isArray(outItems) && outItems.length > 0) {
            const synthPharm = outItems.map(oi => ({
              id: oi.id || uuidv4(),
              billingId: b.id,
              itemType: 'PHARMACY',
              pharmacyItemId: oi.item_id,
              itemName: oi.item_name,
              quantity: Number(oi.quantity || 1),
              unitPrice: Number(oi.selling_price || 0),
              totalPrice: Number(oi.subtotal_sale || (Number(oi.quantity || 1) * Number(oi.selling_price || 0))),
            }))
            bItems = [...bItems, ...synthPharm]
          }
        }
      } catch (e) {
        console.warn('Could not check active stock_outflow_items for edit:', e)
      }
    }

    setPatientName(b.patientName || b.patient_name || '')
    setPatientMRN(b.patientMRN || b.patientMrn || b.patient_mrn || '')
    setVisitDate(b.visitDate || b.visit_date || todayISO())
    setPayMethod(b.paymentMethod || b.payment_method || 'TUNAI')
    setBpjsClaimNo(b.bpjsClaimNumber || b.bpjs_claim_number || '')
    setSelectedDoctor((doctors || []).find(d => d.id === (b.doctorId || b.doctor_id)) || null)
    setDiscount(b.discountAmount || b.discount_amount || 0)

    const svcs = bItems.filter(i => (i.itemType || i.item_type) === 'SERVICE').map(i => {
      const sTariff = (serviceTariffs || []).find(s => s.id === (i.serviceTariffId || i.service_tariff_id) || s.name === (i.itemName || i.item_name))
      return {
        id: i.id || uuidv4(),
        serviceId: sTariff?.id || i.serviceTariffId || i.service_tariff_id || null,
        name: i.itemName || i.item_name,
        price: Number(i.unitPrice ?? i.unit_price ?? sTariff?.price ?? 0),
        qty: Number(i.quantity || 1),
        revenueAccountCode: sTariff?.revenueAccountCode || sTariff?.revenue_account_code || i.revenueAccountCode || i.revenue_account_code || '4-11-001'
      }
    })
    const labs = bItems.filter(i => (i.itemType || i.item_type) === 'LAB').map(i => {
      const sTariff = (serviceTariffs || []).find(s => s.id === (i.serviceTariffId || i.service_tariff_id) || s.name === (i.itemName || i.item_name))
      return {
        id: i.id || uuidv4(),
        serviceId: sTariff?.id || i.serviceTariffId || i.service_tariff_id || null,
        name: i.itemName || i.item_name,
        price: Number(i.unitPrice ?? i.unit_price ?? sTariff?.price ?? 0),
        qty: Number(i.quantity || 1),
        revenueAccountCode: sTariff?.revenueAccountCode || sTariff?.revenue_account_code || i.revenueAccountCode || i.revenue_account_code || '4-12-001'
      }
    })
    const isPaidBefore = (b?.status || '').toUpperCase() === 'PAID'
    const pharms = bItems.filter(i => (i.itemType || i.item_type) === 'PHARMACY').map(i => {
      const itId = i.pharmacyItemId || i.pharmacy_item_id || i.itemId || i.item_id
      const q = Number(i.quantity || 1)
      const currentStk = typeof getItemStock === 'function' ? getItemStock(itId) : 0
      return {
        id: i.id || uuidv4(),
        itemId: itId,
        pharmacyItemId: itId,
        name: i.itemName || i.item_name,
        price: Number(i.unitPrice ?? i.unit_price ?? 0),
        qty: q,
        originalQty: q,
        availableStock: isPaidBefore ? (currentStk + q) : currentStk
      }
    })

    setServiceLines(svcs)
    setLabLines(labs)
    setPharmacyLines(pharms)
    setModal('edit')
  }

  const handleSaveEditBilling = async (actionType = 'PAY_NOW') => {
    if (isSubmittingRef.current || isSubmitting) return
    if (!editingBilling) return
    if ((editingBilling?.status || '').toUpperCase() === 'PAID') {
      toast.error('Billing sudah berstatus LUNAS dan tidak dapat diedit atau ditambah.')
      return
    }
    if (!patientName.trim()) { toast.error('Nama pasien wajib diisi'); return }
    if (!serviceLines.length && !labLines.length && !pharmacyLines.length) {
      toast.error('Minimal 1 item layanan, lab, atau farmasi.')
      return
    }

    isSubmittingRef.current = true
    setIsSubmitting(true)
    try {
      // 0. Ambil informasi obat yang sudah dikeluarkan apotek untuk billing ini
      const { data: existingOutflows } = await supabase
        .from('stock_outflow_entries')
        .select('id, outflow_number, status')
        .eq('billing_id', editingBilling.id)
        .neq('status', 'CANCELLED')

      const outflowIds = (existingOutflows || []).map(o => o.id)
      let dispensedItems = []
      if (outflowIds.length > 0) {
        const { data: oItems } = await supabase
          .from('stock_outflow_items')
          .select('*')
          .in('outflow_id', outflowIds)
        dispensedItems = oItems || []
      }

      // 1. Validasi kuantitas obat jika ada farmasi
      for (const line of pharmacyLines.filter(l => l.itemId)) {
        const requestedQty = parseInt(line.qty) || 0
        if (requestedQty <= 0) {
          isSubmittingRef.current = false
          setIsSubmitting(false)
          toast.error(`Kuantitas obat "${line.name}" harus lebih besar dari 0.`)
          return
        }
        if (actionType === 'PAY_NOW') {
          const dispensed = dispensedItems.filter(oi => oi.item_id === line.itemId)
          const alreadyDispensedQty = dispensed.reduce((s, oi) => s + Number(oi.quantity || 0), 0)
          const additionalNeeded = Math.max(0, requestedQty - alreadyDispensedQty)

          if (additionalNeeded > 0) {
            const available = getItemStock(line.itemId)
            const effectiveAvail = (line.availableStock !== undefined) ? line.availableStock : available
            if (additionalNeeded > effectiveAvail) {
              isSubmittingRef.current = false
              setIsSubmitting(false)
              toast.error(`Stok obat "${line.name}" tidak mencukupi. (Tersedia: ${effectiveAvail}, Tambahan Diminta: ${additionalNeeded})`)
              return
            }
          }
        }
      }

      const subService = serviceLines.reduce((sum, l) => sum + (Number(l.qty || 1) * Number(l.price || 0)), 0)
      const subLab = labLines.reduce((sum, l) => sum + (Number(l.qty || 1) * Number(l.price || 0)), 0)
      const subPharmacy = pharmacyLines.reduce((sum, l) => sum + ((parseFloat(l.qty) || 0) * (parseFloat(l.price) || 0)), 0)
      const ppnAmount = Math.round(subPharmacy * PPN_RATE)
      const maxBeforeDisc = subService + subLab + subPharmacy + ppnAmount
      const discountAmt = Math.min(Math.max(0, Number(discount) || 0), maxBeforeDisc)
      const grandTotal = Math.max(0, maxBeforeDisc - discountAmt)

      const insurancePortion = ['BPJS', 'ASURANSI'].includes(payMethod) ? Math.round(grandTotal * BPJS_RATIO) : 0
      const patientPortion = grandTotal - insurancePortion

      const docFeePct = selectedDoctor ? (Number(selectedDoctor.feePercentage ?? selectedDoctor.fee_percentage) || 70) : 70
      const docName = selectedDoctor ? `${selectedDoctor.title || ''} ${selectedDoctor.fullName || selectedDoctor.name}`.trim() : ''
      const grossDoctorFee = selectedDoctor ? Math.round(subService * (docFeePct / 100)) : 0
      const pph21Calc = calcPPh21Doctor(grossDoctorFee, false)
      const effectiveBranchId = activeBranchId || editingBilling.branchId || editingBilling.branch_id || 'f265df27-e277-4775-8b1d-5f28e585599a'

      const items = [
        ...serviceLines.map(l => ({
          id: uuidv4(),
          billingId: editingBilling.id,
          itemType: 'SERVICE',
          serviceTariffId: l.serviceId || l.id || null,
          itemName: l.name,
          quantity: Number(l.qty || 1),
          unitPrice: Number(l.price || 0),
          totalPrice: Number(l.qty || 1) * Number(l.price || 0)
        })),
        ...labLines.map(l => ({
          id: uuidv4(),
          billingId: editingBilling.id,
          itemType: 'LAB',
          serviceTariffId: l.serviceId || l.id || null,
          itemName: l.name,
          quantity: Number(l.qty || 1),
          unitPrice: Number(l.price || 0),
          totalPrice: Number(l.qty || 1) * Number(l.price || 0)
        })),
        ...pharmacyLines.filter(l => l.itemId).map(l => ({
          id: uuidv4(),
          billingId: editingBilling.id,
          itemType: 'PHARMACY',
          pharmacyItemId: l.itemId || l.pharmacyItemId || null,
          itemName: l.name,
          quantity: parseInt(l.qty) || 1,
          unitPrice: parseFloat(l.price) || 0,
          totalPrice: (parseInt(l.qty) || 1) * (parseFloat(l.price) || 0)
        })),
      ]

      // 1. Identifikasi dan bersihkan outflow lama jika ada item farmasi yang dihapus
      const prevBillingMeds = (billingItems || []).filter(bi => 
        (bi.billingId === editingBilling.id || bi.billing_id === editingBilling.id) && 
        (bi.itemType === 'PHARMACY' || bi.item_type === 'PHARMACY')
      )
      const currentItemIds = new Set(pharmacyLines.filter(l => l.itemId).map(l => l.itemId))
      const removedMeds = prevBillingMeds.filter(pb => {
        const pId = pb.pharmacyItemId || pb.pharmacy_item_id || pb.itemId || pb.item_id
        return pId && !currentItemIds.has(pId)
      })

      for (const rm of removedMeds) {
        const rmId = rm.pharmacyItemId || rm.pharmacy_item_id || rm.itemId || rm.item_id
        await deleteStockOutflowItemByBillingAndItem(editingBilling.id, rmId)
      }

      // 2. Hanya lakukan restok jika billing ini SEBELUMNYA SUDAH BERSTATUS 'PAID' dan sekarang hendak dibayar ulang
      // Jika statusnya masih UNPAID / Belum Lunas, stok belum pernah dikeluarkan sehingga TIDAK BOLEH di-restok!
      if (editingBilling.status === 'PAID') {
        const stockLedgers = await fetchStockLedger()
        const ledgerForThisBill = (stockLedgers || []).filter(l => 
          l.referenceNumber === editingBilling.billingNumber || l.referenceId === editingBilling.id
        )

        const batchNetDeductions = {}
        for (const entry of ledgerForThisBill) {
          if (entry.batchId) {
            if (!batchNetDeductions[entry.batchId]) {
              batchNetDeductions[entry.batchId] = {
                batchId: entry.batchId,
                itemId: entry.itemId,
                unitCost: Number(entry.unitCost || 0),
                netOut: 0
              }
            }
            if (entry.quantityOut > 0) {
              batchNetDeductions[entry.batchId].netOut += Number(entry.quantityOut || 0)
            }
            if (entry.quantityIn > 0 && entry.transactionType === 'REVISION_RESTORE') {
              batchNetDeductions[entry.batchId].netOut -= Number(entry.quantityIn || 0)
            }
          }
        }

        // Kembalikan ke batch hanya sebesar netOut yang benar-benar pernah terpotong (netOut > 0)
        for (const bId of Object.keys(batchNetDeductions)) {
          const itemDed = batchNetDeductions[bId]
          if (itemDed.netOut > 0) {
            const batch = invBatches.find(b => b.id === itemDed.batchId)
            if (batch) {
              const currentQty = Number(batch.quantityCurrent ?? batch.quantity_current ?? 0)
              const restoredQty = currentQty + itemDed.netOut
              await updateBatchQty(itemDed.batchId, restoredQty)
              await insertStockLedger([{
                id: uuidv4(),
                batchId: itemDed.batchId,
                itemId: itemDed.itemId,
                transactionType: 'REVISION_RESTORE',
                referenceId: editingBilling.id,
                referenceNumber: editingBilling.billingNumber,
                quantityIn: itemDed.netOut,
                quantityOut: 0,
                balanceAfter: restoredQty,
                unitCost: itemDed.unitCost,
                totalValue: itemDed.netOut * itemDed.unitCost,
                notes: `Restok revisi billing ${editingBilling.billingNumber}`,
                loggedAt: new Date().toISOString()
              }])
            }
          }
        }
      }

      // ── KASUS 1: SIMPAN SEBAGAI BELUM LUNAS (KEEP_UNPAID) ──
      if (actionType === 'KEEP_UNPAID') {
        // Balikkan jurnal piutang lama jika sudah ada (safely)
        if (editingBilling.journalEntryId) {
          try {
            await reverseJournal(editingBilling.journalEntryId, 'Kasir', `Revisi Piutang Billing ${editingBilling.billingNumber}`, editingBilling.visitDate || editingBilling.visit_date || visitDate)
          } catch (rErr) {
            console.warn('[handleSaveEditBilling] reverseJournal notice:', rErr)
          }
        }

        // Buat jurnal piutang pendapatan baru yang akurat dengan layanan tambahan
        const newJournalId = uuidv4()
        const eNum = generateEntryNumber('BILLING')
        const journalItems = []

        const piutangPasienAcc = getAccountCode('billing_piutang_pasien', appSettings, '1-12-003')
        const bpjsAcc = getAccountCode('billing_piutang_bpjs', appSettings, '1-12-001')
        const insAcc = getAccountCode('billing_piutang_asuransi', appSettings, '1-12-002')
        const ppnAcc = getAccountCode('billing_ppn_output', appSettings, '2-14-001')

        if (payMethod === 'BPJS') {
          if (patientPortion > 0) {
            journalItems.push({
              id: uuidv4(), journalEntryId: newJournalId, accountCode: piutangPasienAcc,
              description: `Piutang Pasien BPJS (Revisi) — ${editingBilling.billingNumber}`, debit: patientPortion, credit: 0
            })
          }
          if (insurancePortion > 0) {
            journalItems.push({
              id: uuidv4(), journalEntryId: newJournalId, accountCode: bpjsAcc,
              description: `Piutang Klaim BPJS (Revisi) — ${editingBilling.billingNumber}`, debit: insurancePortion, credit: 0
            })
          }
        } else if (payMethod === 'ASURANSI') {
          if (patientPortion > 0) {
            journalItems.push({
              id: uuidv4(), journalEntryId: newJournalId, accountCode: piutangPasienAcc,
              description: `Piutang Pasien Asuransi (Revisi) — ${editingBilling.billingNumber}`, debit: patientPortion, credit: 0
            })
          }
          if (insurancePortion > 0) {
            journalItems.push({
              id: uuidv4(), journalEntryId: newJournalId, accountCode: insAcc,
              description: `Piutang Klaim Asuransi (Revisi) — ${editingBilling.billingNumber}`, debit: insurancePortion, credit: 0
            })
          }
        } else {
          journalItems.push({
            id: uuidv4(), journalEntryId: newJournalId, accountCode: piutangPasienAcc,
            description: `Piutang Pasien Umum (Revisi Belum Lunas) — ${editingBilling.billingNumber}`, debit: grandTotal, credit: 0
          })
        }

        const revenueByAccount = {}
        serviceLines.forEach(l => {
          const defaultActionAcc = getAccountCode('billing_action', appSettings, '4-11-003')
          const accCode = l.revenueAccountCode || defaultActionAcc
          revenueByAccount[accCode] = (revenueByAccount[accCode] || 0) + (Number(l.qty || 1) * Number(l.price || 0))
        })
        labLines.forEach(l => {
          const defaultLabAcc = getAccountCode('billing_lab', appSettings, '4-12-001')
          const accCode = l.revenueAccountCode || defaultLabAcc
          revenueByAccount[accCode] = (revenueByAccount[accCode] || 0) + (Number(l.qty || 1) * Number(l.price || 0))
        })
        Object.entries(revenueByAccount).forEach(([accCode, amount]) => {
          if (amount > 0) {
            const accDesc = accCode === getAccountCode('billing_action', appSettings, '4-11-003') ? 'Pendapatan Tindakan Medis & BHP' : accCode === getAccountCode('billing_lab', appSettings, '4-12-001') ? 'Pendapatan Laboratorium' : 'Pendapatan Konsultasi Dokter'
            journalItems.push({ id: uuidv4(), journalEntryId: newJournalId, accountCode: accCode, description: `${accDesc} — ${editingBilling.billingNumber}`, debit: 0, credit: amount })
          }
        })

        const pharmacyRevAccounts = {}
        pharmacyLines.filter(l => l.itemId).forEach(l => {
          const lineVal = (parseFloat(l.qty) || 0) * (parseFloat(l.price) || 0)
          if (lineVal > 0) {
            const item = pharmacyItems.find(p => p.id === l.itemId)
            const isBHP = item?.category === 'BHP' || item?.category === 'PEMAKAIAN BHP' || (item?.itemCode || item?.item_code || '').startsWith('BHP-')
            const isOTC = (item?.category || item?.itemCategory || '').toUpperCase().includes('OTC') || (item?.category || item?.itemCategory || '').toUpperCase().includes('GENERIK') || (item?.category || item?.itemCategory || '').toUpperCase().includes('BEBAS')
            const defaultRev = isBHP
              ? getAccountCode('billing_pharmacy_bhp', appSettings, '4-13-003')
              : isOTC
                ? getAccountCode('billing_pharmacy_otc', appSettings, '4-13-002')
                : getAccountCode('billing_pharmacy_ethical', appSettings, '4-13-001')
            const itemRev = item?.coaRevenueCode || item?.coa_revenue_code
            const revAcc = (itemRev && !['4-13-001', '4-13-002', '4-13-003'].includes(itemRev)) ? itemRev : defaultRev
            pharmacyRevAccounts[revAcc] = (pharmacyRevAccounts[revAcc] || 0) + lineVal
          }
        })
        Object.entries(pharmacyRevAccounts).forEach(([accCode, amount]) => {
          if (amount > 0) {
            const accDesc = accCode === '4-13-003' ? 'Pendapatan Penjualan BHP Medis (DPP)' : accCode === '4-13-002' ? 'Pendapatan Penjualan Obat OTC / Generik (DPP)' : 'Penjualan Obat Etikal (DPP)'
            journalItems.push({ id: uuidv4(), journalEntryId: newJournalId, accountCode: accCode, description: `${accDesc} — ${editingBilling.billingNumber}`, debit: 0, credit: amount })
          }
        })

        if (ppnAmount > 0) journalItems.push({ id: uuidv4(), journalEntryId: newJournalId, accountCode: ppnAcc, description: `Utang PPN 11% — ${editingBilling.billingNumber}`, debit: 0, credit: ppnAmount })
        if (discountAmt > 0) {
          const discountAcc = getAccountCode('billing_discount', appSettings, '4-14-001')
          journalItems.push({ id: uuidv4(), journalEntryId: newJournalId, accountCode: discountAcc, description: `Potongan / Diskon Penjualan — ${editingBilling.billingNumber}`, debit: discountAmt, credit: 0 })
        }

        const td = journalItems.reduce((s, i) => s + (i.debit || 0), 0)
        const tc = journalItems.reduce((s, i) => s + (i.credit || 0), 0)

        await saveJournalDraft({
          id: newJournalId, branchId: effectiveBranchId, entryNumber: eNum,
          transactionDate: visitDate, description: `Piutang Billing Pasien ${patientName} — ${editingBilling.billingNumber}`,
          entryType: 'BILLING', totalDebit: td, totalCredit: tc
        }, journalItems)
        await postJournalEntry(newJournalId, 'System-Billing')

        const updatedBillingObj = {
          id: editingBilling.id,
          patientName,
          patientMRN,
          doctorId: selectedDoctor?.id || null,
          doctorName: docName,
          visitDate,
          paymentMethod: payMethod,
          bpjsClaimNumber: bpjsClaimNo,
          subtotalDoctorServices: subService,
          subtotalLab: subLab,
          subtotalServices: subService + subLab,
          subtotalPharmacy: subPharmacy,
          discountAmount: discountAmt,
          ppnAmount,
          grandTotal,
          patientPortion,
          insurancePortion,
          status: 'UNPAID',
          journalEntryId: newJournalId,
          updatedAt: new Date().toISOString()
        }
        await updateBilling(editingBilling.id, updatedBillingObj)
        await deleteBillingItemsByBilling(editingBilling.id)
        await insertBillingItems(items)

        // Sinkronkan pengeluaran resep obat pasien ke modul Farmasi (/stock-outflow)
        if (pharmacyLines.some(l => l.itemId && (parseInt(l.qty) || 0) > 0)) {
          await syncBillingPharmacyOutflow({
            billingId: editingBilling.id,
            billingNumber: editingBilling.billingNumber,
            patientName,
            doctorName: docName,
            branchId: effectiveBranchId,
            visitDate,
            pharmacyLines,
            status: 'POSTED',
            cogsTotal: 0
          })
        }

        await refreshAll()
        toast.success(`Data layanan ${editingBilling.billingNumber} (${patientName}) berhasil disimpan. Status: BELUM LUNAS.`)
        setModal(null)
        setEditingBilling(null)
        resetForm()
        return
      }

      // ── KASUS 2: PEMBAYARAN LUNAS (PAY_NOW) ──
      // Sesuai prinsip akuntansi klinis & akrual: Jurnal pendapatan/piutang awal TIDAK dibalikkan
      // Jika terdapat revisi item/tarif layanan sebelum bayar, sinkronkan jurnal piutang/pendapatan awal
      let billingJournalId = editingBilling.journalEntryId || editingBilling.journal_entry_id
      try {
        const billingJournalItems = []
        const piutangPasienAcc = getAccountCode('billing_piutang_pasien', appSettings, '1-12-003')
        const bpjsAcc = getAccountCode('billing_piutang_bpjs', appSettings, '1-12-001')
        const insAcc = getAccountCode('billing_piutang_asuransi', appSettings, '1-12-002')
        const ppnAcc = getAccountCode('billing_ppn_output', appSettings, '2-14-001')

        const effectiveBJournalId = billingJournalId || uuidv4()

        if (payMethod === 'BPJS') {
          if (patientPortion > 0) {
            billingJournalItems.push({
              id: uuidv4(), journalEntryId: effectiveBJournalId, accountCode: piutangPasienAcc,
              description: `Piutang Pasien BPJS — ${editingBilling.billingNumber}`, debit: patientPortion, credit: 0
            })
          }
          if (insurancePortion > 0) {
            billingJournalItems.push({
              id: uuidv4(), journalEntryId: effectiveBJournalId, accountCode: bpjsAcc,
              description: `Piutang Klaim BPJS — ${editingBilling.billingNumber}`, debit: insurancePortion, credit: 0
            })
          }
        } else if (payMethod === 'ASURANSI') {
          if (patientPortion > 0) {
            billingJournalItems.push({
              id: uuidv4(), journalEntryId: effectiveBJournalId, accountCode: piutangPasienAcc,
              description: `Piutang Pasien Asuransi — ${editingBilling.billingNumber}`, debit: patientPortion, credit: 0
            })
          }
          if (insurancePortion > 0) {
            billingJournalItems.push({
              id: uuidv4(), journalEntryId: effectiveBJournalId, accountCode: insAcc,
              description: `Piutang Klaim Asuransi — ${editingBilling.billingNumber}`, debit: insurancePortion, credit: 0
            })
          }
        } else {
          billingJournalItems.push({
            id: uuidv4(), journalEntryId: effectiveBJournalId, accountCode: piutangPasienAcc,
            description: `Piutang Pasien Umum — ${editingBilling.billingNumber}`, debit: grandTotal, credit: 0
          })
        }

        const revByAcc = {}
        serviceLines.forEach(l => {
          const defaultActionAcc = getAccountCode('billing_action', appSettings, '4-11-003')
          const accCode = l.revenueAccountCode || defaultActionAcc
          revByAcc[accCode] = (revByAcc[accCode] || 0) + (Number(l.qty || 1) * Number(l.price || 0))
        })
        labLines.forEach(l => {
          const defaultLabAcc = getAccountCode('billing_lab', appSettings, '4-12-001')
          const accCode = l.revenueAccountCode || defaultLabAcc
          revByAcc[accCode] = (revByAcc[accCode] || 0) + (Number(l.qty || 1) * Number(l.price || 0))
        })
        Object.entries(revByAcc).forEach(([accCode, amount]) => {
          if (amount > 0) {
            const accDesc = accCode === getAccountCode('billing_action', appSettings, '4-11-003') ? 'Pendapatan Tindakan Medis & BHP' : accCode === getAccountCode('billing_lab', appSettings, '4-12-001') ? 'Pendapatan Laboratorium' : 'Pendapatan Konsultasi Dokter'
            billingJournalItems.push({ id: uuidv4(), journalEntryId: effectiveBJournalId, accountCode: accCode, description: `${accDesc} — ${editingBilling.billingNumber}`, debit: 0, credit: amount })
          }
        })

        const pharmRevAccs = {}
        pharmacyLines.filter(l => l.itemId).forEach(l => {
          const lineVal = (parseFloat(l.qty) || 0) * (parseFloat(l.price) || 0)
          if (lineVal > 0) {
            const item = pharmacyItems.find(p => p.id === l.itemId)
            const isBHP = item?.category === 'BHP' || item?.category === 'PEMAKAIAN BHP' || (item?.itemCode || item?.item_code || '').startsWith('BHP-')
            const isOTC = (item?.category || item?.itemCategory || '').toUpperCase().includes('OTC') || (item?.category || item?.itemCategory || '').toUpperCase().includes('GENERIK') || (item?.category || item?.itemCategory || '').toUpperCase().includes('BEBAS')
            const defaultRev = isBHP
              ? getAccountCode('billing_pharmacy_bhp', appSettings, '4-13-003')
              : isOTC
                ? getAccountCode('billing_pharmacy_otc', appSettings, '4-13-002')
                : getAccountCode('billing_pharmacy_ethical', appSettings, '4-13-001')
            const itemRev = item?.coaRevenueCode || item?.coa_revenue_code
            const revAcc = (itemRev && !['4-13-001', '4-13-002', '4-13-003'].includes(itemRev)) ? itemRev : defaultRev
            pharmRevAccs[revAcc] = (pharmRevAccs[revAcc] || 0) + lineVal
          }
        })
        Object.entries(pharmRevAccs).forEach(([accCode, amount]) => {
          if (amount > 0) {
            const accDesc = accCode === '4-13-003' ? 'Pendapatan Penjualan BHP Medis (DPP)' : accCode === '4-13-002' ? 'Pendapatan Penjualan Obat OTC / Generik (DPP)' : 'Penjualan Obat Etikal (DPP)'
            billingJournalItems.push({ id: uuidv4(), journalEntryId: effectiveBJournalId, accountCode: accCode, description: `${accDesc} — ${editingBilling.billingNumber}`, debit: 0, credit: amount })
          }
        })

        if (ppnAmount > 0) billingJournalItems.push({ id: uuidv4(), journalEntryId: effectiveBJournalId, accountCode: ppnAcc, description: `Utang PPN 11% — ${editingBilling.billingNumber}`, debit: 0, credit: ppnAmount })
        if (discountAmt > 0) {
          const discountAcc = getAccountCode('billing_discount', appSettings, '4-14-001')
          billingJournalItems.push({ id: uuidv4(), journalEntryId: effectiveBJournalId, accountCode: discountAcc, description: `Potongan / Diskon Penjualan — ${editingBilling.billingNumber}`, debit: discountAmt, credit: 0 })
        }

        const tdBill = billingJournalItems.reduce((s, i) => s + (i.debit || 0), 0)
        const tcBill = billingJournalItems.reduce((s, i) => s + (i.credit || 0), 0)

        if (billingJournalId) {
          await deleteJournalItemsByEntry(billingJournalId)
          await insertJournalItems(billingJournalItems)
          const { error: updJErr } = await supabase.from('journal_entries').update({
            total_debit: tdBill,
            total_credit: tcBill,
            transaction_date: visitDate,
            description: `Piutang Billing Pasien ${patientName} — ${editingBilling.billingNumber}`,
            updated_at: new Date().toISOString()
          }).eq('id', billingJournalId)
          if (updJErr) throw updJErr
        } else {
          billingJournalId = effectiveBJournalId
          const eNum = generateEntryNumber('BILLING')
          await saveJournalDraft({
            id: billingJournalId,
            branchId: effectiveBranchId,
            entryNumber: eNum,
            transactionDate: visitDate,
            description: `Piutang Billing Pasien ${patientName} — ${editingBilling.billingNumber}`,
            entryType: 'BILLING',
            totalDebit: tdBill,
            totalCredit: tcBill
          }, billingJournalItems)
          await postJournalEntry(billingJournalId, 'System-Billing')
        }
      } catch (jSyncErr) {
        console.warn('[handleSaveEditBilling] Sync initial journal error:', jSyncErr)
      }

      await deleteDoctorFeeRecordByBilling(editingBilling.id)

      // Potong stok obat FIFO pada saat pembayaran lunas kasir (berbasis tanggal pemeriksaan/transaksi)
      const hppDebits = {}
      const hppCredits = {}
      for (const line of pharmacyLines.filter(l => l.itemId)) {
        const requestedQty = parseInt(line.qty) || 0
        if (requestedQty <= 0) continue

        // Deplete stock using FIFO with visitDate
        const cogsDetails = await depleteInventoryFIFO(line.itemId, requestedQty, editingBilling.billingNumber, effectiveBranchId, visitDate)
        cogsDetails.forEach(d => {
          const val = d.qty * d.unitCostPrice
          if (val > 0) {
            hppDebits[d.coaCOGSCode] = (hppDebits[d.coaCOGSCode] || 0) + val
            hppCredits[d.coaInventoryCode] = (hppCredits[d.coaInventoryCode] || 0) + val
          }
        })
      }

      // Buat JURNAL OTOMATIS HPP & PENGELUARAN OBAT FARMASI (COGS FIFO — sesuai /coa)
      let editHppJournalId = null
      const editHppItems = []
      Object.entries(hppDebits).forEach(([coaCode, val]) => {
        if (val > 0) {
          editHppItems.push({ id: uuidv4(), journalEntryId: 'PENDING', accountCode: coaCode, description: `HPP Penjualan Obat — ${editingBilling.billingNumber}`, debit: val, credit: 0 })
        }
      })
      Object.entries(hppCredits).forEach(([coaCode, val]) => {
        if (val > 0) {
          editHppItems.push({ id: uuidv4(), journalEntryId: 'PENDING', accountCode: coaCode, description: `Persediaan Obat Terjual — ${editingBilling.billingNumber}`, debit: 0, credit: val })
        }
      })
      const tdEditHpp = editHppItems.reduce((s, i) => s + (i.debit || 0), 0)
      const tcEditHpp = editHppItems.reduce((s, i) => s + (i.credit || 0), 0)
      if (editHppItems.length > 0 && tdEditHpp > 0) {
        editHppJournalId = uuidv4()
        const editHppEntryNum = generateEntryNumber('HPP')
        const finalEditHppItems = editHppItems.map(it => ({ ...it, journalEntryId: editHppJournalId }))
        await saveJournalDraft({
          id: editHppJournalId,
          branchId: effectiveBranchId,
          entryNumber: editHppEntryNum,
          transactionDate: visitDate,
          description: `HPP & Pengeluaran Obat Pasien ${patientName} — ${editingBilling.billingNumber}`,
          entryType: 'STOCK_OUTFLOW',
          totalDebit: tdEditHpp,
          totalCredit: tcEditHpp
        }, finalEditHppItems)
        await postJournalEntry(editHppJournalId, 'System-Farmasi')
      }

      // Integrasikan / perbarui pengeluaran obat pasien di modul Farmasi (/stock-outflow)
      if (pharmacyLines.some(l => l.itemId && (parseInt(l.qty) || 0) > 0)) {
        const totalMedHpp = Object.values(hppDebits).reduce((a, b) => a + b, 0)
        await syncBillingPharmacyOutflow({
          billingId: editingBilling.id,
          billingNumber: editingBilling.billingNumber,
          patientName,
          doctorName: docName,
          branchId: effectiveBranchId,
          visitDate,
          pharmacyLines,
          status: 'POSTED',
          cogsTotal: totalMedHpp,
          journalEntryId: editHppJournalId
        })
      } else if (outflowIds.length > 0) {
        await supabase
          .from('stock_outflow_entries')
          .update({ status: 'POSTED', updated_at: new Date().toISOString() })
          .in('id', outflowIds)
      }

      // Buat JURNAL PEMBAYARAN KASIR:
      // Debet: Kas/Bank
      // Kredit: Piutang Pasien / BPJS / Asuransi
      // Debet: Beban Jasa Medis (JP) Dokter
      // Kredit: Hutang Jasa Medis (JP) Dokter (& Utang PPh 21)
      // Debet: HPP Penjualan Obat
      // Kredit: Persediaan Obat
      const paymentJournalId = uuidv4()
      const paymentEntryNum = generateEntryNumber('BILLING')
      const paymentJournalItems = []

      const cashAcc = getAccountCode('billing_cash', appSettings, '1-11-002')
      const transferAcc = getAccountCode('billing_transfer', appSettings, '1-11-005')
      const qrisAcc = getAccountCode('billing_qris', appSettings, '1-11-004')
      const piutangPasienAcc = getAccountCode('billing_piutang_pasien', appSettings, '1-12-003')
      const bpjsAcc = getAccountCode('billing_piutang_bpjs', appSettings, '1-12-001')
      const insAcc = getAccountCode('billing_piutang_asuransi', appSettings, '1-12-002')
      const pph21Acc = getAccountCode('billing_pph21_payable', appSettings, '2-13-001')
      const docFeePayableAcc = getAccountCode('billing_doctor_fee_payable', appSettings, '2-12-003')
      const docFeeAcc = getAccountCode('billing_doctor_fee', appSettings, '6-12-001')

      const paymentAssetAcc = payMethod === 'TRANSFER' ? transferAcc : payMethod === 'QRIS' ? qrisAcc : cashAcc

      if (['TUNAI', 'QRIS', 'TRANSFER', 'MIXED'].includes(payMethod)) {
        // Debet: Kas/Bank, Kredit: Piutang Pasien
        paymentJournalItems.push({
          id: uuidv4(), journalEntryId: paymentJournalId, accountCode: paymentAssetAcc,
          description: `Penerimaan Kasir (${payMethod}) — ${editingBilling.billingNumber}`, debit: grandTotal, credit: 0
        })
        paymentJournalItems.push({
          id: uuidv4(), journalEntryId: paymentJournalId, accountCode: piutangPasienAcc,
          description: `Pelunasan Piutang Pasien Umum — ${editingBilling.billingNumber}`, debit: 0, credit: grandTotal
        })
      } else if (payMethod === 'BPJS') {
        if (patientPortion > 0) {
          paymentJournalItems.push({
            id: uuidv4(), journalEntryId: paymentJournalId, accountCode: cashAcc,
            description: `Penerimaan Kasir Iuran Pasien BPJS — ${editingBilling.billingNumber}`, debit: patientPortion, credit: 0
          })
          paymentJournalItems.push({
            id: uuidv4(), journalEntryId: paymentJournalId, accountCode: piutangPasienAcc,
            description: `Pelunasan Piutang Pasien BPJS — ${editingBilling.billingNumber}`, debit: 0, credit: patientPortion
          })
        }
      } else {
        // ASURANSI
        if (patientPortion > 0) {
          paymentJournalItems.push({
            id: uuidv4(), journalEntryId: paymentJournalId, accountCode: cashAcc,
            description: `Penerimaan Kasir Selisih Asuransi — ${editingBilling.billingNumber}`, debit: patientPortion, credit: 0
          })
          paymentJournalItems.push({
            id: uuidv4(), journalEntryId: paymentJournalId, accountCode: piutangPasienAcc,
            description: `Pelunasan Piutang Pasien Asuransi — ${editingBilling.billingNumber}`, debit: 0, credit: patientPortion
          })
        }
      }

      // Debet: Beban JP Dokter, Kredit: Hutang JP Dokter (& Utang PPh 21)
      if (grossDoctorFee > 0 && selectedDoctor) {
        paymentJournalItems.push({
          id: uuidv4(), journalEntryId: paymentJournalId, accountCode: docFeeAcc,
          description: `Beban Jasa Medis (JP) ${docName} — ${editingBilling.billingNumber}`, debit: grossDoctorFee, credit: 0
        })
        if (pph21Calc.pph21Amount > 0) {
          paymentJournalItems.push({
            id: uuidv4(), journalEntryId: paymentJournalId, accountCode: pph21Acc,
            description: `Utang PPh 21 ${docName} — ${editingBilling.billingNumber}`, debit: 0, credit: pph21Calc.pph21Amount
          })
        }
        paymentJournalItems.push({
          id: uuidv4(), journalEntryId: paymentJournalId, accountCode: docFeePayableAcc,
          description: `Hutang Jasa Medis (JP) Net ${docName} — ${editingBilling.billingNumber}`, debit: 0, credit: pph21Calc.netToDoctor
        })
      }

      const tdPay = paymentJournalItems.reduce((s, i) => s + (i.debit || 0), 0)
      const tcPay = paymentJournalItems.reduce((s, i) => s + (i.credit || 0), 0)

      if (paymentJournalItems.length > 0 && tdPay > 0) {
        await saveJournalDraft({
          id: paymentJournalId,
          branchId: effectiveBranchId,
          entryNumber: paymentEntryNum,
          transactionDate: visitDate,
          description: `Pembayaran Billing Pasien ${patientName} — ${editingBilling.billingNumber}`,
          entryType: 'BILLING',
          totalDebit: tdPay,
          totalCredit: tcPay
        }, paymentJournalItems)
        await postJournalEntry(paymentJournalId, 'System-Billing')
      }

      // Record doctor fee and PPh21 to doctor_fee_records
      if (selectedDoctor && grossDoctorFee > 0) {
        try {
          await insertDoctorFeeRecord({
            id: uuidv4(),
            billingId: editingBilling.id,
            doctorId: selectedDoctor.id,
            doctorName: docName,
            doctorNpwp: selectedDoctor.npwp || selectedDoctor.doctor_npwp || '',
            grossJasaMedis: grossDoctorFee,
            dppAmount: pph21Calc.dpp,
            taxRate: pph21Calc.rate * 100,
            pph21Amount: pph21Calc.pph21Amount,
            netToDoctor: pph21Calc.netToDoctor,
            cumulativeGrossYtd: 0,
            journalEntryId: paymentJournalId,
            createdAt: new Date().toISOString()
          })
        } catch (dfErr) {
          console.warn('[handleSaveEditBilling] Doctor fee record insert error:', dfErr.message)
        }
      }

      // Update patient_billings ke status PAID
      const updatedBillingObj = {
        id: editingBilling.id,
        patientName,
        patientMRN,
        doctorId: selectedDoctor?.id || null,
        doctorName: docName,
        visitDate,
        paymentMethod: payMethod,
        bpjsClaimNumber: bpjsClaimNo,
        subtotalDoctorServices: subService,
        subtotalLab: subLab,
        subtotalServices: subService + subLab,
        subtotalPharmacy: subPharmacy,
        discountAmount: discountAmt,
        ppnAmount,
        grandTotal,
        patientPortion,
        insurancePortion,
        status: 'PAID',
        journalEntryId: billingJournalId,
        updatedAt: new Date().toISOString()
      }
      await updateBilling(editingBilling.id, updatedBillingObj)
      await deleteBillingItemsByBilling(editingBilling.id)
      await insertBillingItems(items)

      await insertAuditLog({
        id: uuidv4(), user_id: 'system', user_name: 'Kasir', user_role: 'system',
        action: 'PAY_BILLING', module: 'BILLING',
        detail: `Pembayaran billing ${editingBilling.billingNumber} (${patientName}) selesai. Status: PAID`,
        created_at: new Date().toISOString()
      })

      await refreshAll()
      toast.success(`Pembayaran billing ${editingBilling.billingNumber} (${patientName}) berhasil diproses. Status: LUNAS.`)
      setModal(null)
      setEditingBilling(null)
      resetForm()
    } catch (err) {
      console.error('[handleSaveEditBilling] Error:', err.message)
      toast.error(`Gagal memproses billing: ${err.message}`)
    } finally {
      isSubmittingRef.current = false
      setIsSubmitting(false)
    }
  }

  const filtered = useMemo(() =>
    (billings || [])
      .filter(b => statusFilter === 'ALL' || b.status === statusFilter)
      .filter(b => {
        if (!search) return true
        const s = search.toLowerCase()
        return (
          (b.patientName || b.patient_name || '').toLowerCase().includes(s) ||
          (b.billingNumber || b.billing_number || '').toLowerCase().includes(s) ||
          (b.patientMRN || b.patientMrn || b.patient_mrn || '').toLowerCase().includes(s) ||
          (b.doctorName || b.doctor_name || '').toLowerCase().includes(s)
        )
      })
      .sort((a, b) => new Date(b.visitDate || b.createdAt || 0) - new Date(a.visitDate || a.createdAt || 0)),
    [billings, statusFilter, search])

  return (
    <div className="space-y-5">
      {/* ── Header ──────────────────────────────────────────── */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="page-title">Kasir &amp; Billing Pasien</h1>
          <p className="text-sm text-slate-400 mt-0.5">Pendaftaran pasien &amp; transaksi bertahap — kasir checkout — PPh 21 dokter otomatis</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="px-3.5 py-2 text-sm font-semibold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg flex items-center gap-1.5 transition-colors shadow-sm"
            onClick={() => setModal('cancelled-report')}
            title="Lihat & unduh Laporan Pasien Batal Periksa (PDF & Excel)"
          >
            <XCircle className="w-4 h-4 text-red-600" />
            Laporan Batal Periksa
            {cancelledBillingsAll.length > 0 && (
              <span className="ml-0.5 px-1.5 py-0.5 text-[11px] font-bold bg-red-600 text-white rounded-full">
                {cancelledBillingsAll.length}
              </span>
            )}
          </button>
          <button className="btn-danger-red" onClick={() => { resetForm(); setModal('new') }}>
            <Plus className="w-4 h-4" />Billing Baru
          </button>
        </div>
      </div>

      {/* ── Filter bar ──────────────────────────────────────── */}
      <div className="card card-body">
        <div className="flex flex-wrap gap-3 items-center">
          <SearchInput value={search} onChange={setSearch} placeholder="Cari nama pasien, No. RM, atau no. billing…" className="w-64" />
          <select className="form-select w-44" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
            <option value="ALL">Semua Status</option>
            <option value="UNPAID">Belum Lunas (Tertunda)</option>
            <option value="PAID">Lunas (Selesai)</option>
            <option value="DRAFT">Draft</option>
            <option value="CANCELLED">Batal Periksa</option>
          </select>
          {statusFilter === 'CANCELLED' && (
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                className="btn-secondary text-xs py-1.5 px-2.5 flex items-center gap-1"
                onClick={() => {
                  exportCancelledPatientsPDF({
                    cancelledBillings: filtered,
                    periodLabel: 'Sesuai Filter Tabel',
                    doctorLabel: 'Semua Dokter',
                    branchName: activeBranch?.entityName || '',
                    appSettings
                  })
                  toast.success('Laporan PDF Pasien Batal Periksa berhasil diunduh.')
                }}
              >
                <FileText className="w-3.5 h-3.5 text-red-600" />Unduh PDF
              </button>
              <button
                type="button"
                className="btn-success text-xs py-1.5 px-2.5 flex items-center gap-1"
                onClick={() => {
                  exportCancelledPatientsExcel({
                    cancelledBillings: filtered,
                    periodLabel: 'Sesuai Filter Tabel',
                    doctorLabel: 'Semua Dokter',
                    branchName: activeBranch?.entityName || '',
                    appSettings
                  })
                  toast.success('Laporan Excel Pasien Batal Periksa berhasil diunduh.')
                }}
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />Unduh Excel
              </button>
            </div>
          )}
          <span className="ml-auto text-sm text-slate-400">{filtered.length} transaksi</span>
        </div>
      </div>

      {/* ── Table ───────────────────────────────────────────── */}
      <div className="card">
        <div className="overflow-x-auto">
          <table className="table-base">
            <thead>
              <tr>
                <th>No. Billing</th><th>Tanggal</th><th>Nama Pasien</th><th>Dokter</th>
                <th>Metode</th><th className="text-right">Total</th>
                <th>Status</th><th className="text-center">Aksi</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr><td colSpan={8} className="text-center py-12 text-slate-400">Belum ada transaksi billing</td></tr>
              ) : filtered.map(rawB => {
                const b = getEffectiveBilling(rawB)
                const isCancelled = (b.status || '').toUpperCase() === 'CANCELLED'
                const isPaid = (b.status || '').toUpperCase() === 'PAID'
                return (
                <tr key={b.id} className={isCancelled ? 'bg-red-50/40 opacity-80' : ''}>
                  <td className="font-mono text-xs text-primary-700 font-bold">{b.billingNumber}</td>
                  <td className="text-sm">{fmtDate(b.visitDate)}</td>
                  <td className="font-bold text-sm text-slate-800">
                    <div>{b.patientName}</div>
                    {(b.patientMRN || b.patientMrn || b.patient_mrn) && (
                      <div className="text-[10px] font-mono font-normal text-slate-500">
                        RM: {b.patientMRN || b.patientMrn || b.patient_mrn}
                      </div>
                    )}
                  </td>
                  <td className="text-sm text-slate-500">{b.doctorName || '—'}</td>
                  <td><span className="badge badge-blue">{b.paymentMethod === 'TUNAI' ? 'TUNAI' : paymentMethodLabel(b.paymentMethod)}</span></td>
                  <td className="text-right font-mono text-sm font-bold">{fmtIDR(b.grandTotal)}</td>
                  <td>
                    {isCancelled ? (
                      <Badge label="Batal Periksa" variant="red" />
                    ) : (
                      <StatusBadge status={b.status} />
                    )}
                  </td>
                  <td className="text-center">
                    <div className="flex items-center justify-center gap-1.5">
                      <button className="btn-action-edit" onClick={() => handleOpenViewModal(b)} title="Lihat Rincian & Nota">
                        <Eye className="w-3.5 h-3.5" />
                      </button>
                      <button className="p-1.5 text-blue-600 hover:bg-blue-50 rounded transition-colors" onClick={() => handlePrintReceipt(b)} title="Cetak Kuitansi Nota (PDF 1/2 A4)">
                        <Printer className="w-3.5 h-3.5" />
                      </button>
                      {isPaid || isCancelled ? (
                        <button
                          className="p-1.5 text-slate-300 rounded cursor-not-allowed opacity-40"
                          disabled
                          title={isPaid ? 'Billing sudah lunas, tidak dapat diedit' : 'Pendaftaran sudah dibatalkan (Batal Periksa)'}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <button
                          className="p-1.5 text-amber-600 hover:bg-amber-50 rounded transition-colors cursor-pointer"
                          onClick={() => handleOpenEditModal(b)}
                          title="Edit / Tambah Transaksi"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {b.status === 'UNPAID' && (
                        <button
                          className="px-2 py-1 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded shadow-sm flex items-center gap-1 transition-colors ml-0.5"
                          onClick={() => handleOpenEditModal(b)}
                          title="Klik untuk Proses Pembayaran Pasien (Bayar)"
                        >
                          <CreditCard className="w-3 h-3" />
                          Bayar
                        </button>
                      )}
                      {!isPaid && !isCancelled && (
                        <button
                          className="px-2 py-1 text-xs font-bold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded flex items-center gap-1 transition-colors"
                          onClick={() => handleCancelExam(b)}
                          disabled={isSubmitting}
                          title="Batalkan pendaftaran pemeriksaan pasien (Status: Batal Periksa)"
                        >
                          <XCircle className="w-3 h-3" />
                          Batal Periksa
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* ── New / Edit Billing Modal ─────────────────────────── */}
      <Modal open={modal === 'new' || modal === 'edit'} onClose={() => { setModal(null); setEditingBilling(null); setPatientSuggestField(null) }} title={modal === 'edit' ? `Edit & Revisi Billing — ${editingBilling?.billingNumber}` : `Billing Baru — ${billingNumber}`} size="xl"
        footer={
          <div className="flex items-center justify-between w-full">
            <div className="flex items-center gap-2">
              <button className="btn-secondary" onClick={() => { setModal(null); setEditingBilling(null); setPatientSuggestField(null) }}>Tutup</button>
              {modal === 'edit' && editingBilling && editingBilling.status !== 'PAID' && editingBilling.status !== 'CANCELLED' && (
                <button
                  type="button"
                  className="px-3.5 py-2 text-sm font-semibold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg flex items-center gap-1.5 transition-colors disabled:opacity-50"
                  onClick={() => handleCancelExam(editingBilling)}
                  disabled={isSubmitting}
                  title="Batalkan pendaftaran pemeriksaan pasien ini"
                >
                  <XCircle className="w-4 h-4" />
                  Batal Periksa
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              {modal === 'new' ? (
                <>
                  <button
                    type="button"
                    className="px-4 py-2 text-sm font-semibold text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-300 rounded-lg flex items-center gap-1.5 transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
                    onClick={handleRegisterPatient}
                    disabled={isSubmitting}
                    title="Simpan pendaftaran pasien dengan transaksi tertunda (Belum Lunas)"
                  >
                    <UserCheck className="w-4 h-4 text-amber-600" />
                    {isSubmitting ? 'Mendaftarkan...' : 'Daftar (Belum Lunas)'}
                  </button>
                  <button
                    type="button"
                    className="btn-success px-5 flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                    onClick={handleCheckout}
                    disabled={isSubmitting}
                    title="Proses checkout dan bayar penuh (Status: Lunas)"
                  >
                    <CheckCircle className="w-4 h-4" />
                    {isSubmitting ? 'Memproses...' : 'Bayar (Lunas)'}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="px-4 py-2 text-sm font-semibold text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-300 rounded-lg flex items-center gap-1.5 transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed"
                    onClick={() => handleSaveEditBilling('KEEP_UNPAID')}
                    disabled={isSubmitting}
                    title="Simpan perubahan data pendaftaran pasien (Status tetap Belum Lunas)"
                  >
                    <UserCheck className="w-4 h-4 text-amber-600" />
                    {isSubmitting ? 'Menyimpan...' : 'Simpan (Belum Lunas)'}
                  </button>
                  <button
                    type="button"
                    className="btn-success px-5 flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
                    onClick={() => handleSaveEditBilling('PAY_NOW')}
                    disabled={isSubmitting}
                    title="Selesaikan transaksi dan proses pembayaran kasir (Status: Lunas)"
                  >
                    <CreditCard className="w-4 h-4" />
                    {isSubmitting ? 'Memproses Bayar...' : 'Bayar Sekarang (Lunas)'}
                  </button>
                </>
              )}
            </div>
          </div>
        }
      >
        <div className="space-y-5">
          {/* Pasien + Dokter */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="lg:col-span-2 relative">
              <label className="form-label flex items-center justify-between">
                <span>Nama Pasien *</span>
                <span className="text-[10px] font-normal text-slate-400">
                  Database: {patientDatabase.length} pasien terdaftar
                </span>
              </label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  className="form-input pl-8"
                  value={patientName}
                  onFocus={() => setPatientSuggestField('name')}
                  onBlur={() => setTimeout(() => setPatientSuggestField(prev => prev === 'name' ? null : prev), 180)}
                  onKeyDown={e => { if (e.key === 'Escape') setPatientSuggestField(null) }}
                  onChange={e => { setPatientName(e.target.value); setPatientSuggestField('name') }}
                  placeholder="Ketik nama pasien untuk mencari di database…"
                  autoComplete="off"
                />
              </div>
              {patientSuggestField === 'name' && (
                <div className="absolute z-40 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-xl shadow-lg max-h-56 overflow-y-auto">
                  {patientSuggestions.length > 0 ? (
                    <ul className="divide-y divide-slate-100">
                      {patientSuggestions.map(p => (
                        <li
                          key={p.key}
                          onMouseDown={e => { e.preventDefault(); handleSelectPatientFromDb(p) }}
                          className="px-3 py-2 hover:bg-primary-50 cursor-pointer flex items-center justify-between gap-2 text-xs transition-colors"
                        >
                          <div>
                            <div className="font-bold text-slate-800">{p.name}</div>
                            <div className="text-[10px] text-slate-500 font-mono">
                              RM: {p.mrn || '—'} • Terakhir: {p.lastVisit ? fmtDate(p.lastVisit) : '—'}
                            </div>
                          </div>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0">
                            {p.visitCount}× periksa
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : patientName.trim().length >= 1 ? (
                    <div className="px-3 py-2.5 text-xs text-slate-500 flex items-center gap-2">
                      <Info className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                      <span>Pasien <strong>"{patientName.trim()}"</strong> tidak ditemukan di database — akan didaftarkan sebagai pasien baru.</span>
                    </div>
                  ) : (
                    <div className="px-3 py-2.5 text-xs text-slate-400">Belum ada data pasien di database.</div>
                  )}
                </div>
              )}
            </div>
            <div className="relative">
              <label className="form-label">No. MRN / RM</label>
              <input
                className="form-input"
                value={patientMRN}
                onFocus={() => setPatientSuggestField('mrn')}
                onBlur={() => setTimeout(() => setPatientSuggestField(prev => prev === 'mrn' ? null : prev), 180)}
                onKeyDown={e => { if (e.key === 'Escape') setPatientSuggestField(null) }}
                onChange={e => { setPatientMRN(e.target.value); setPatientSuggestField('mrn') }}
                placeholder="Cari / input No. RM…"
                autoComplete="off"
              />
              {patientSuggestField === 'mrn' && (
                <div className="absolute z-40 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-xl shadow-lg max-h-56 overflow-y-auto min-w-[240px]">
                  {patientSuggestions.length > 0 ? (
                    <ul className="divide-y divide-slate-100">
                      {patientSuggestions.map(p => (
                        <li
                          key={p.key}
                          onMouseDown={e => { e.preventDefault(); handleSelectPatientFromDb(p) }}
                          className="px-3 py-2 hover:bg-primary-50 cursor-pointer flex items-center justify-between gap-2 text-xs transition-colors"
                        >
                          <div>
                            <div className="font-mono font-bold text-primary-700">{p.mrn || 'Tanpa RM'}</div>
                            <div className="text-[11px] font-semibold text-slate-800">{p.name}</div>
                          </div>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 shrink-0">
                            {p.visitCount}×
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : patientMRN.trim().length >= 1 ? (
                    <div className="px-3 py-2.5 text-xs text-slate-500 flex items-center gap-2">
                      <Info className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                      <span>No. RM <strong>"{patientMRN.trim()}"</strong> tidak ditemukan di database.</span>
                    </div>
                  ) : (
                    <div className="px-3 py-2.5 text-xs text-slate-400">Belum ada data RM di database.</div>
                  )}
                </div>
              )}
            </div>
            <div>
              <label className="form-label">Tanggal Kunjungan</label>
              <input type="date" className="form-input" value={visitDate} onChange={e => setVisitDate(e.target.value)} />
            </div>
            <div className="lg:col-span-2">
              <label className="form-label flex items-center gap-1.5">
                <Stethoscope className="w-3.5 h-3.5 text-primary-600" />Dokter Pemeriksa
              </label>
              <SearchableSelect
                value={selectedDoctor?.id || ''}
                onChange={val => setSelectedDoctor(activeDoctors.find(d => d.id === val) || null)}
                options={doctorOptions}
                placeholder="— Pilih dokter (opsional) —"
                hideValue={true}
                searchPlaceholder="Ketik nama dokter…"
              />
              {selectedDoctor && (
                <p className="text-xs text-primary-600 mt-1">
                  SIP: {selectedDoctor.sipNumber || '—'} | {selectedDoctor.bankName} {selectedDoctor.bankAccountNumber || '—'}
                </p>
              )}
            </div>
            <div>
              <label className="form-label">Metode Pembayaran</label>
              <select className="form-select" value={payMethod} onChange={e => setPayMethod(e.target.value)}>
                {PAYMENT_METHODS.map(m => <option key={m} value={m}>{paymentMethodLabel(m)}</option>)}
              </select>
            </div>
            {['BPJS', 'ASURANSI'].includes(payMethod) && (
              <div>
                <label className="form-label">No. Klaim / Polis</label>
                <input className="form-input" value={bpjsClaimNo} onChange={e => setBpjsClaimNo(e.target.value)} />
              </div>
            )}
          </div>

          {/* Layanan Medis */}
          <div>
            <label className="form-label">Layanan Medis</label>
            <div className="mb-3">
              <SearchableSelect
                value=""
                onChange={addSvc}
                options={serviceOptions}
                placeholder="— Tambah Layanan Medis —"
                hideValue={true}
                searchPlaceholder="Ketik nama layanan..."
              />
            </div>
            {serviceLines.length > 0 && (
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <table className="table-base">
                  <thead>
                    <tr>
                      <th>Layanan</th>
                      <th style={{ width: 80 }} className="text-right">Qty</th>
                      <th style={{ width: 130 }} className="text-right">Harga</th>
                      <th style={{ width: 130 }} className="text-right">Sub-Total</th>
                      <th style={{ width: 40 }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {serviceLines.map(l => (
                      <tr key={l.id}>
                        <td className="text-sm">{l.name}</td>
                        <td>
                          <input type="number" className="form-input text-right text-xs py-1 w-16" value={l.qty} min={1}
                            onChange={e => setServiceLines(ls => ls.map(x => x.id === l.id ? { ...x, qty: parseInt(e.target.value) || 1 } : x))} />
                        </td>
                        <td className="text-right">
                          <input type="number" className="form-input text-right text-xs py-1 w-28 font-mono inline-block" value={l.price} min={0} step={1000}
                            onChange={e => setServiceLines(ls => ls.map(x => x.id === l.id ? { ...x, price: parseFloat(e.target.value) || 0 } : x))} />
                        </td>
                        <td className="text-right font-mono text-sm font-bold">{fmtIDR(l.qty * l.price)}</td>
                        <td>
                          <button type="button" onClick={() => removeSvc(l.id)} className="p-1 text-slate-300 hover:text-red-500">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Pemeriksaan Laboratorium */}
          <div>
            <label className="form-label flex items-center gap-2">
              <span className="inline-flex items-center justify-center w-6 h-6 bg-blue-100 text-blue-600 rounded-full text-xs font-bold">L</span>
              Pemeriksaan Laboratorium
            </label>
            <div className="mb-3">
              <SearchableSelect
                value=""
                onChange={addLab}
                options={labOptions}
                placeholder="— Tambah Pemeriksaan Lab —"
                hideValue={true}
                searchPlaceholder="Ketik nama pemeriksaan lab..."
              />
            </div>
            {labLines.length > 0 && (
              <div className="border border-blue-200 rounded-xl overflow-hidden bg-blue-50/30">
                <table className="table-base">
                  <thead>
                    <tr className="bg-blue-50">
                      <th>Pemeriksaan Lab</th>
                      <th style={{ width: 80 }} className="text-right">Qty</th>
                      <th style={{ width: 130 }} className="text-right">Harga</th>
                      <th style={{ width: 130 }} className="text-right">Sub-Total</th>
                      <th style={{ width: 40 }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {labLines.map(l => (
                      <tr key={l.id}>
                        <td className="text-sm font-medium text-blue-900">{l.name}</td>
                        <td>
                          <input type="number" className="form-input text-right text-xs py-1 w-16" value={l.qty} min={1}
                            onChange={e => setLabLines(ls => ls.map(x => x.id === l.id ? { ...x, qty: parseInt(e.target.value) || 1 } : x))} />
                        </td>
                        <td className="text-right">
                          <input type="number" className="form-input text-right text-xs py-1 w-28 font-mono inline-block" value={l.price} min={0} step={1000}
                            onChange={e => setLabLines(ls => ls.map(x => x.id === l.id ? { ...x, price: parseFloat(e.target.value) || 0 } : x))} />
                        </td>
                        <td className="text-right font-mono text-sm font-bold text-blue-700">{fmtIDR(l.qty * l.price)}</td>
                        <td>
                          <button type="button" onClick={() => removeLab(l.id)} className="p-1 text-slate-300 hover:text-red-500">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Farmasi */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <label className="form-label mb-0 flex items-center gap-1.5 font-semibold text-slate-800">
                <Pill className="w-4 h-4 text-emerald-600" />
                Item Farmasi / Resep Obat Pasien
              </label>
              <span className="text-xs text-amber-800 font-semibold bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-lg flex items-center gap-1.5 shadow-sm">
                <Lock className="w-3.5 h-3.5 text-amber-600" />
                Resep Obat Dikelola di Menu Farmasi (/stock-outflow)
              </span>
            </div>

            <div className="mb-3 p-3 bg-amber-50/80 border border-amber-200 rounded-lg text-xs text-amber-900 flex items-start gap-2">
              <Info className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
              <div>
                <strong>SOP Integrasi Farmasi &amp; Kasir:</strong> Tombol input obat dinonaktifkan di kasir untuk menjamin sinkronisasi kartu stok dan laporan farmasi. Penambahan atau perubahan obat pasien <strong>hanya dapat dilakukan oleh bagian Farmasi</strong> melalui menu <strong>Pengeluaran Farmasi (/stock-outflow)</strong>.
              </div>
            </div>

            {pharmacyLines.length > 0 ? (
              <div className="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-sm">
                <table className="table-base">
                  <thead>
                    <tr className="bg-slate-50 text-slate-700">
                      <th>Nama Obat</th>
                      <th className="text-center" style={{ width: 100 }}>Quantity</th>
                      <th className="text-right" style={{ width: 140 }}>Harga Satuan</th>
                      <th className="text-right" style={{ width: 140 }}>Sub-Total</th>
                      <th className="text-center" style={{ width: 70 }}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pharmacyLines.map((l, idx) => {
                      const dynamicStk = typeof getItemStock === 'function' ? getItemStock(l.itemId) : 0
                      const availableStock = l.availableStock !== undefined
                        ? l.availableStock
                        : (dynamicStk + (l.originalQty || 0))
                      const isOverStock = availableStock > 0 ? l.qty > availableStock : false

                      return (
                        <tr key={l.id || idx} className={isOverStock ? 'bg-red-50 border-l-4 border-red-500' : ''}>
                          <td className="p-3">
                            <div className="font-medium text-slate-900">{l.name}</div>
                            <div className="text-xs text-slate-400 mt-0.5">
                              Dikeluarkan oleh Farmasi • Stok tersedia: {availableStock} unit
                              {isOverStock && <span className="ml-2 text-red-600 font-semibold">⚠️ Melebihi stok!</span>}
                            </div>
                          </td>
                          <td className="p-2 text-center">
                            <span className="inline-block px-3 py-1 bg-slate-100 text-slate-800 font-mono font-bold rounded text-xs border border-slate-200" title="Kuantitas obat ditetapkan oleh Farmasi">
                              {l.qty}
                            </span>
                          </td>
                          <td className="text-right font-mono text-sm px-3 text-slate-600">{fmtIDR(l.price)}</td>
                          <td className="text-right font-mono text-sm font-bold px-3 text-primary-700">{fmtIDR(l.qty * l.price)}</td>
                          <td className="text-center p-2">
                            <span className="p-1.5 text-slate-400 inline-flex items-center justify-center rounded cursor-not-allowed" title="Obat pasien dikelola di /stock-outflow oleh Farmasi">
                              <Lock className="w-3.5 h-3.5 text-slate-400" />
                            </span>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                  <tfoot className="bg-slate-50 border-t border-slate-200">
                    <tr>
                      <td colSpan={3} className="text-right font-semibold px-3 py-2 text-slate-700">Sub-total Farmasi:</td>
                      <td className="text-right font-mono font-bold text-lg px-3 py-2 text-primary-700">{fmtIDR(subPharmacy)}</td>
                      <td></td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            ) : (
              <div className="border-2 border-dashed border-slate-200 rounded-xl p-6 text-center bg-slate-50">
                <Package className="w-12 h-12 text-slate-300 mx-auto mb-2" />
                <p className="text-sm font-medium text-slate-600 mb-0.5">Belum ada obat yang dikeluarkan dari Farmasi</p>
                <p className="text-xs text-slate-400">
                  Resep obat pasien diinput dan diverifikasi secara resmi oleh bagian Farmasi di menu <strong>Pengeluaran Farmasi (/stock-outflow)</strong>.
                </p>
              </div>
            )}
          </div>

          {/* Ringkasan */}
          <div className="bg-slate-50 rounded-xl p-4 space-y-2">
            <div className="flex justify-between text-sm"><span className="text-slate-600">Sub-total Jasa Medis</span><span className="font-mono">{fmtIDR(subService)}</span></div>
            <div className="flex justify-between text-sm"><span className="text-slate-600">Sub-total Laboratorium</span><span className="font-mono">{fmtIDR(subLab)}</span></div>
            <div className="flex justify-between text-sm"><span className="text-slate-600">Sub-total Farmasi</span><span className="font-mono">{fmtIDR(subPharmacy)}</span></div>
            <div className="flex justify-between text-sm"><span className="text-slate-500">PPN 11% (Farmasi)</span><span className="font-mono">{fmtIDR(ppnAmount)}</span></div>
            <div className="flex items-center gap-3 text-sm">
              <span className="text-slate-500">Diskon</span>
              <input type="number" className="form-input text-right w-40 py-1" value={discount} min={0} step={1000}
                onChange={e => setDiscount(parseFloat(e.target.value) || 0)} />
            </div>
            <div className="border-t border-slate-200 pt-2 flex justify-between font-bold">
              <span>Grand Total</span>
              <span className="font-mono text-primary-700 text-lg">{fmtIDR(grandTotal)}</span>
            </div>
            {['BPJS', 'ASURANSI'].includes(payMethod) && (
              <>
                <div className="flex justify-between text-sm text-emerald-700"><span>Bagian Pasien (20%)</span><span className="font-mono">{fmtIDR(patientPortion)}</span></div>
                <div className="flex justify-between text-sm text-blue-700"><span>Bagian {payMethod} (80%)</span><span className="font-mono">{fmtIDR(insurancePortion)}</span></div>
              </>
            )}
            {selectedDoctor && grossDoctorFee > 0 && (
              <div className="border-t border-slate-200 pt-2 space-y-1">
                <p className="text-xs font-semibold text-slate-600">PPh 21 Dokter — {selectedDoctor.title} {selectedDoctor.fullName}:</p>
                <div className="flex justify-between text-xs text-slate-500"><span>Bruto ({feeRate}% × Jasa Medis Dokter)</span><span className="font-mono">{fmtIDR(grossDoctorFee)}</span></div>
                <div className="flex justify-between text-xs text-slate-500"><span>DPP (50%)</span><span className="font-mono">{fmtIDR(pph21Calc.dpp)}</span></div>
                <div className="flex justify-between text-xs text-red-600"><span>PPh 21 ({(pph21Calc.rate * 100).toFixed(0)}%)</span><span className="font-mono">({fmtIDR(pph21Calc.pph21Amount)})</span></div>
                <div className="flex justify-between text-xs text-emerald-700 font-medium"><span>Bersih ke Dokter</span><span className="font-mono">{fmtIDR(pph21Calc.netToDoctor)}</span></div>
              </div>
            )}
          </div>
        </div>
      </Modal>

      {/* ── View Detail Modal (Professional Half-A4 Receipt Preview) ── */}
      <Modal
        open={modal === 'view'}
        onClose={() => { setModal(null); setModalItems([]) }}
        title={`Rincian Kuitansi & Nota — ${selected?.billingNumber || ''}`}
        size="xl"
        footer={
          <div className="flex items-center justify-between w-full">
            <span className="text-xs text-slate-400">
              Ukuran Kertas: 1/2 A4 (A5 Landscape: 210 × 148 mm)
            </span>
            <div className="flex items-center gap-2">
              <button className="btn-secondary" onClick={() => setModal(null)}>Tutup</button>
              {selected && (
                <button
                  className="btn-primary flex items-center gap-1.5"
                  onClick={() => handlePrintReceipt(selected)}
                >
                  <Printer className="w-4 h-4" />
                  Cetak Nota (PDF 1/2 A4)
                </button>
              )}
            </div>
          </div>
        }
      >
        {selected && (
          <div className="bg-white border border-slate-200 rounded-xl p-6 shadow-sm font-sans space-y-4">
            {/* Kop Surat Klinik */}
            <div className="flex items-start justify-between border-b-2 border-primary-900 pb-3">
              <div className="flex items-center gap-3">
                <div className="w-12 h-12 bg-primary-700 text-white rounded-xl flex items-center justify-center font-bold text-xl shadow-md">
                  {(appSettings?.companyName || 'K').charAt(0).toUpperCase()}
                </div>
                <div>
                  <h3 className="font-bold text-lg text-slate-900 tracking-wide">
                    {appSettings?.companyName || 'KLINIK PRATAMA SUBEKTI'}
                  </h3>
                  <p className="text-xs text-slate-500">
                    {appSettings?.address || 'Jl. Raya Subekti No. 12, Jakarta'}
                  </p>
                  <p className="text-xs text-slate-500">
                    {appSettings?.phone || '(021) 7890-1234'} • Izin Operasional Klinik No: 503/KLINIK/2024
                  </p>
                </div>
              </div>

              {/* Status Stamp Badge */}
              <div className="text-right">
                <div className="text-xs font-semibold uppercase text-slate-400 tracking-wider mb-1">Status Pembayaran</div>
                {selected.status === 'PAID' ? (
                  <span className="inline-flex items-center gap-1 px-3 py-1 bg-emerald-50 border-2 border-emerald-500 text-emerald-700 font-extrabold text-sm rounded-lg shadow-sm">
                    ✓ LUNAS
                  </span>
                ) : selected.status === 'CANCELLED' ? (
                  <span className="inline-flex items-center gap-1 px-3 py-1 bg-red-50 border-2 border-red-500 text-red-700 font-extrabold text-sm rounded-lg shadow-sm">
                    ✕ BATAL PERIKSA
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-3 py-1 bg-amber-50 border-2 border-amber-500 text-amber-700 font-extrabold text-sm rounded-lg shadow-sm">
                    ⚠ BELUM LUNAS
                  </span>
                )}
              </div>
            </div>

            {/* Title */}
            <div className="text-center py-1">
              <h4 className="text-sm font-extrabold text-primary-900 uppercase tracking-widest">
                Kuitansi / Nota Pembayaran Rawat Jalan
              </h4>
              <p className="text-xs text-slate-400">Dokumen Transaksi Keuangan Resmi (Ukuran 1/2 A4)</p>
            </div>

            {/* Info Grid */}
            <div className="grid grid-cols-2 gap-4 bg-slate-50 rounded-lg p-3 text-xs border border-slate-200">
              <div className="space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-slate-500">No. Billing</span>
                  <span className="font-mono font-bold text-slate-900">{selected.billingNumber}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Nama Pasien</span>
                  <span className="font-semibold text-slate-900">{selected.patientName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">No. Rekam Medis (MRN)</span>
                  <span className="font-mono font-semibold text-primary-700">{selected.patientMRN || selected.patientMrn || selected.patient_mrn || '—'}</span>
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-slate-500">Tanggal Transaksi</span>
                  <span className="font-medium text-slate-900">{fmtDate(selected.visitDate)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Dokter Pemeriksa</span>
                  <span className="font-medium text-slate-900">{selected.doctorName || '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Metode Pembayaran</span>
                  <span className="font-semibold text-primary-700">
                    {paymentMethodLabel(selected.paymentMethod)} {selected.bpjsClaimNumber ? `(${selected.bpjsClaimNumber})` : ''}
                  </span>
                </div>
              </div>
            </div>

            {/* Items Table */}
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                  <tr>
                    <th className="py-2 px-3 text-center w-10">No</th>
                    <th className="py-2 px-3 text-left">Deskripsi Layanan / Obat</th>
                    <th className="py-2 px-3 text-left w-32">Kategori</th>
                    <th className="py-2 px-3 text-right w-14">Qty</th>
                    <th className="py-2 px-3 text-right w-28">Harga Satuan</th>
                    <th className="py-2 px-3 text-right w-32">Subtotal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loadingItems ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-slate-400">
                        Memuat rincian transaksi...
                      </td>
                    </tr>
                  ) : viewItems.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-slate-400">
                        Tidak ada rincian item transaksi terlampir
                      </td>
                    </tr>
                  ) : (
                    viewItems.map((item, idx) => {
                      const typeLabel = resolveBillingItemCategory(item, serviceTariffs, pharmacyItems)
                      const badgeClass = getBillingCategoryBadgeClass(typeLabel)
                      const name = item.itemName || item.item_name || 'Layanan / Obat'
                      const qty = Number(item.quantity || 1)
                      const price = Number(item.unitPrice ?? item.unit_price ?? 0)
                      const total = Number(item.totalPrice ?? item.total_price ?? (qty * price))
                      return (
                        <tr key={item.id || idx} className="hover:bg-slate-50">
                          <td className="py-2 px-3 text-center text-slate-400">{idx + 1}</td>
                          <td className="py-2 px-3 font-medium text-slate-800">{name}</td>
                          <td className="py-2 px-3">
                            <span className={`px-2 py-0.5 rounded text-[10px] font-semibold ${badgeClass}`}>
                              {typeLabel}
                            </span>
                          </td>
                          <td className="py-2 px-3 text-right text-slate-700">{qty}</td>
                          <td className="py-2 px-3 text-right font-mono text-slate-700">{fmtIDR(price)}</td>
                          <td className="py-2 px-3 text-right font-mono font-bold text-slate-900">{fmtIDR(total)}</td>
                        </tr>
                      )
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Ringkasan Subtotal */}
            <div className="flex justify-end pt-1">
              <div className="w-72 space-y-1.5 text-xs">
                {(selected.subtotalDoctorServices || selected.subtotal_doctor_services || selected.subtotalServices) > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal Jasa Dokter:</span>
                    <span className="font-mono">{fmtIDR(selected.subtotalDoctorServices || selected.subtotal_doctor_services || selected.subtotalServices)}</span>
                  </div>
                )}
                {(selected.subtotalLab || selected.subtotal_lab) > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal Laboratorium:</span>
                    <span className="font-mono">{fmtIDR(selected.subtotalLab || selected.subtotal_lab)}</span>
                  </div>
                )}
                {(selected.subtotalPharmacy || selected.subtotal_pharmacy) > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>Subtotal Farmasi &amp; Obat:</span>
                    <span className="font-mono">{fmtIDR(selected.subtotalPharmacy || selected.subtotal_pharmacy)}</span>
                  </div>
                )}
                {(selected.ppnAmount || selected.ppn_amount) > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>PPN 11% (Farmasi):</span>
                    <span className="font-mono">{fmtIDR(selected.ppnAmount || selected.ppn_amount)}</span>
                  </div>
                )}
                {(selected.discountAmount || selected.discount_amount) > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>Diskon / Potongan:</span>
                    <span className="font-mono text-red-600">-{fmtIDR(selected.discountAmount || selected.discount_amount)}</span>
                  </div>
                )}
                <div className="border-t-2 border-slate-300 pt-1.5 flex justify-between font-bold text-sm text-primary-900">
                  <span>Grand Total:</span>
                  <span className="font-mono text-base">{fmtIDR(selected.grandTotal)}</span>
                </div>
                {['BPJS', 'ASURANSI'].includes(selected.paymentMethod) && (
                  <div className="bg-slate-50 rounded p-2 text-[11px] space-y-1 border border-slate-200 mt-1">
                    <div className="flex justify-between text-emerald-700">
                      <span>Bagian Pasien:</span>
                      <span className="font-mono font-bold">{fmtIDR(selected.patientPortion)}</span>
                    </div>
                    <div className="flex justify-between text-blue-700">
                      <span>Klaim {selected.paymentMethod}:</span>
                      <span className="font-mono font-bold">{fmtIDR(selected.insurancePortion)}</span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Tanda Tangan Footer */}
            <div className="grid grid-cols-2 pt-6 text-center text-xs text-slate-600">
              <div>
                <p>Pasien / Keluarga Pasien,</p>
                <div className="h-14"></div>
                <p className="font-bold border-t border-slate-300 inline-block px-8 pt-1">
                  ( {selected.patientName || 'Pasien'} )
                </p>
              </div>
              <div>
                <p>Petugas Kasir / Administrasi,</p>
                <div className="h-14"></div>
                <p className="font-bold border-t border-slate-300 inline-block px-8 pt-1">
                  ( {appSettings?.cashierName || appSettings?.cashier_name || selected.cashierName || selected.createdBy || 'Bagian Kasir Klinik'} )
                </p>
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* ── Laporan Pasien Batal Periksa Modal (Export PDF & Excel Profesional) ── */}
      <Modal
        open={modal === 'cancelled-report'}
        onClose={() => setModal(null)}
        title="Laporan Pasien Batal Periksa"
        size="xl"
        footer={
          <div className="flex flex-wrap items-center justify-between gap-2 w-full">
            <span className="text-xs text-slate-400">
              Format dokumen resmi dilengkapi Kop Surat Klinik, Ringkasan, Blok Pengesahan &amp; Footer.
            </span>
            <div className="flex items-center gap-2">
              <button type="button" className="btn-secondary" onClick={() => setModal(null)}>Tutup</button>
              <button
                type="button"
                className="btn-secondary flex items-center gap-1.5 border-red-200 text-red-700 hover:bg-red-50"
                onClick={() => {
                  exportCancelledPatientsPDF({
                    cancelledBillings: filteredCancelledBillings,
                    periodLabel: cancelPeriodLabel,
                    doctorLabel: cancelDoctorLabel,
                    branchName: activeBranch?.entityName || '',
                    appSettings
                  })
                  toast.success('Laporan PDF Pasien Batal Periksa berhasil diunduh.')
                }}
              >
                <FileText className="w-4 h-4 text-red-600" />
                Unduh PDF
              </button>
              <button
                type="button"
                className="btn-success flex items-center gap-1.5"
                onClick={() => {
                  exportCancelledPatientsExcel({
                    cancelledBillings: filteredCancelledBillings,
                    periodLabel: cancelPeriodLabel,
                    doctorLabel: cancelDoctorLabel,
                    branchName: activeBranch?.entityName || '',
                    appSettings
                  })
                  toast.success('Laporan Excel Pasien Batal Periksa berhasil diunduh.')
                }}
              >
                <FileSpreadsheet className="w-4 h-4" />
                Unduh Excel
              </button>
            </div>
          </div>
        }
      >
        <div className="space-y-4">
          {/* Filter Bar */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label className="form-label text-xs">Filter Periode</label>
              <select className="form-select text-sm" value={cancelFilterType} onChange={e => setCancelFilterType(e.target.value)}>
                <option value="ALL">Semua Periode</option>
                <option value="DAILY">Harian / Rentang Tanggal</option>
                <option value="MONTHLY">Bulanan</option>
                <option value="YEARLY">Tahunan</option>
              </select>
            </div>
            <div>
              <label className="form-label text-xs">Dokter Pemeriksa</label>
              <select className="form-select text-sm" value={cancelDoctor} onChange={e => setCancelDoctor(e.target.value)}>
                <option value="ALL">Semua Dokter</option>
                {doctorOptions.map(d => (
                  <option key={d.value} value={d.value}>{d.label}</option>
                ))}
              </select>
            </div>
            {cancelFilterType === 'DAILY' && (
              <>
                <div>
                  <label className="form-label text-xs">Tanggal Awal</label>
                  <input type="date" className="form-input text-sm" value={cancelStartDate} onChange={e => setCancelStartDate(e.target.value)} />
                </div>
                <div>
                  <label className="form-label text-xs">Tanggal Akhir</label>
                  <input type="date" className="form-input text-sm" value={cancelEndDate} onChange={e => setCancelEndDate(e.target.value)} />
                </div>
              </>
            )}
            {cancelFilterType === 'MONTHLY' && (
              <>
                <div>
                  <label className="form-label text-xs">Bulan</label>
                  <select className="form-select text-sm" value={cancelMonth} onChange={e => setCancelMonth(Number(e.target.value))}>
                    {['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'].map((m, idx) => (
                      <option key={idx} value={idx + 1}>{m}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="form-label text-xs">Tahun</label>
                  <input type="number" className="form-input text-sm" value={cancelYear} onChange={e => setCancelYear(Number(e.target.value))} />
                </div>
              </>
            )}
            {cancelFilterType === 'YEARLY' && (
              <div>
                <label className="form-label text-xs">Tahun</label>
                <input type="number" className="form-input text-sm" value={cancelYear} onChange={e => setCancelYear(Number(e.target.value))} />
              </div>
            )}
          </div>

          {/* Summary KPIs */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-xl bg-red-50 border border-red-200 p-3">
              <p className="text-xs text-red-700 font-medium">Total Pasien Batal Periksa</p>
              <p className="text-xl font-extrabold text-red-800 mt-0.5">{filteredCancelledBillings.length} Pasien</p>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
              <p className="text-xs text-slate-600 font-medium">Estimasi Jasa &amp; Farmasi Dibatalkan</p>
              <p className="text-xl font-extrabold text-slate-800 tracking-tight font-sans mt-0.5">
                {fmtIDR(filteredCancelledBillings.reduce((s, b) => s + Number(b.grandTotal ?? b.grand_total ?? 0), 0))}
              </p>
            </div>
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3">
              <p className="text-xs text-emerald-700 font-medium">Dampak Jurnal Akuntansi</p>
              <p className="text-sm font-bold text-emerald-800 mt-1">Saldo Bersih Rp 0 (Jurnal Dibalik)</p>
            </div>
          </div>

          {/* Preview Table */}
          <div className="border border-slate-200 rounded-xl overflow-hidden max-h-80 overflow-y-auto">
            <table className="table-base text-xs">
              <thead className="sticky top-0 bg-slate-100 z-10">
                <tr>
                  <th className="text-center w-10">No</th>
                  <th>No. Billing</th>
                  <th>Tgl Visit</th>
                  <th>No. RM</th>
                  <th>Nama Pasien</th>
                  <th>Dokter</th>
                  <th>Metode</th>
                  <th className="text-right">Total Dibatalkan</th>
                  <th className="text-center">Status</th>
                </tr>
              </thead>
              <tbody>
                {filteredCancelledBillings.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="text-center py-10 text-slate-400">
                      Tidak ada data pasien batal periksa pada periode yang dipilih.
                    </td>
                  </tr>
                ) : (
                  filteredCancelledBillings.map((b, idx) => (
                    <tr key={b.id} className="hover:bg-red-50/30">
                      <td className="text-center text-slate-400">{idx + 1}</td>
                      <td className="font-mono font-bold text-primary-700">{b.billingNumber || b.billing_number}</td>
                      <td>{fmtDate(b.visitDate || b.visit_date)}</td>
                      <td className="font-mono text-slate-700">{b.patientMRN || b.patientMrn || b.patient_mrn || '—'}</td>
                      <td className="font-semibold text-slate-800">{b.patientName || b.patient_name}</td>
                      <td className="text-slate-600">{b.doctorName || b.doctor_name || '—'}</td>
                      <td>{paymentMethodLabel(b.paymentMethod || b.payment_method)}</td>
                      <td className="text-right font-mono font-bold text-red-700">{fmtIDR(b.grandTotal ?? b.grand_total ?? 0)}</td>
                      <td className="text-center"><Badge label="Batal Periksa" variant="red" /></td>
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
