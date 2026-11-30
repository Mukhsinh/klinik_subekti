import { useState, useEffect, useMemo, useRef } from 'react'
import { supabase } from '../../lib/supabase'
import { useStore } from '../../store/useStore'
import { getAccountCode } from '../../utils/accountMapping'
import { Search, Save, Package, RefreshCw, Download, Upload, FileDown, CheckCircle, AlertTriangle, TrendingUp, Lock } from 'lucide-react'
import { fmtIDR, fmtNum } from '../../utils/format'
import toast from 'react-hot-toast'
import { v4 as uuidv4 } from 'uuid'
import * as XLSX from 'xlsx'
import Modal from '../../components/ui/Modal'
import Alert from '../../components/ui/Alert'

export default function InventoryItemOpeningBalancePage() {
    const { activeBranchId, branches, appSettings, refreshAll, logActivity } = useStore()
    const [pharmacyItems, setPharmacyItems] = useState([])
    const [invBatches, setInvBatches] = useState([])
    const [existingOpeningItemIds, setExistingOpeningItemIds] = useState(new Set())
    const [transactedItemIds, setTransactedItemIds] = useState(new Set())
    const [searchTerm, setSearchTerm] = useState('')
    const [fiscalYear, setFiscalYear] = useState(new Date().getFullYear())
    const [editableBalances, setEditableBalances] = useState({})
    const [touchedItemIds, setTouchedItemIds] = useState(new Set())
    const [saving, setSaving] = useState(false)
    const [saveNotice, setSaveNotice] = useState(null)
    const [loading, setLoading] = useState(true)

    // Item yang sudah memiliki saldo awal ATAU sudah memiliki transaksi stok tidak boleh ditimpa
    const lockedItemIds = useMemo(() => {
        const combined = new Set()
        existingOpeningItemIds.forEach(id => combined.add(id))
        transactedItemIds.forEach(id => combined.add(id))
        return combined
    }, [existingOpeningItemIds, transactedItemIds])

    // Import modal state
    const [importModal, setImportModal] = useState(false)
    const [importRows, setImportRows] = useState([])
    const [importErrs, setImportErrs] = useState([])
    const [importing, setImporting] = useState(false)
    const fileRef = useRef(null)

    // Load data dari Supabase langsung tanpa useStore
    useEffect(() => {
        loadData()
    }, [])

    const loadData = async () => {
        setLoading(true)
        try {
            // Fetch pharmacy items
            const { data: itemsData, error: itemsError } = await supabase
                .from('pharmacy_items')
                .select('*')
                .eq('is_active', true)
                .order('item_name')

            if (itemsError) throw itemsError

            // Fetch seluruh batch inventaris untuk mendeteksi saldo awal & transaksi penerimaan (GRN)
            const { data: allBatchesData, error: batchesError } = await supabase
                .from('inventory_batches')
                .select('*')

            if (batchesError) throw batchesError

            const isSaldoAwalBatch = (b) => {
                const bNum = String(b?.batch_number || '').toUpperCase()
                const grnRef = String(b?.grn_reference || '').toUpperCase()
                return bNum.includes('SALDO-AWAL') || grnRef === 'SALDO-AWAL'
            }

            const batchesData = (allBatchesData || []).filter(isSaldoAwalBatch)

            // Fetch kartu stok untuk mendeteksi item yang sudah memiliki saldo awal atau transaksi stok
            const { data: allLedgerData, error: ledgerError } = await supabase
                .from('stock_ledger_cards')
                .select('batch_id, item_id, transaction_type, reference_number, reference_id, quantity_in, quantity_out')

            if (ledgerError) throw ledgerError

            // Fetch paid billings untuk memastikan transaksi BILLING benar-benar sudah lunas (PAID)
            const { data: paidBillings } = await supabase
                .from('patient_billings')
                .select('id, billing_number')
                .eq('status', 'PAID')

            const paidBillingKeys = new Set()
            ;(paidBillings || []).forEach(b => {
                if (b.id) paidBillingKeys.add(b.id)
                if (b.billing_number) paidBillingKeys.add(b.billing_number)
            })

            const existingOpeningSet = new Set()
            const transactedSet = new Set()

            // 1. Identifikasi item yang sudah memiliki batch SALDO-AWAL atau batch non-saldo-awal (GRN, dll)
            for (const b of (allBatchesData || [])) {
                if (!b.item_id) continue
                if (isSaldoAwalBatch(b)) {
                    existingOpeningSet.add(b.item_id)
                    if (Number(b.quantity_received ?? 0) > 0 && Number(b.quantity_current ?? 0) < Number(b.quantity_received ?? 0)) {
                        transactedSet.add(b.item_id)
                    }
                } else {
                    transactedSet.add(b.item_id)
                }
            }

            // 2. Identifikasi item yang sudah tercatat di stock_ledger_cards (saldo awal maupun transaksi mutasi)
            for (const t of (allLedgerData || [])) {
                if (!t.item_id) continue
                const transType = String(t.transaction_type || '').toUpperCase()
                const refNum = String(t.reference_number || '').toUpperCase()
                if (transType === 'SALDO_AWAL' || refNum === 'SALDO-AWAL') {
                    existingOpeningSet.add(t.item_id)
                } else if (transType === 'BILLING' || transType === 'PATIENT_SALE') {
                    if (paidBillingKeys.has(t.reference_number) || paidBillingKeys.has(t.reference_id)) {
                        transactedSet.add(t.item_id)
                    }
                } else {
                    transactedSet.add(t.item_id)
                }
            }

            setExistingOpeningItemIds(existingOpeningSet)
            setTransactedItemIds(transactedSet)

            // Normalize data
            const normalizedItems = (itemsData || []).map(item => ({
                id: item.id,
                itemCode: item.item_code,
                skuCode: item.sku_code,
                itemName: item.item_name,
                category: item.category,
                baseUnit: item.base_unit,
                coaInventoryCode: item.coa_inventory_code,
                coaCOGSCode: item.coa_cogs_code,
                sellingPrice: item.selling_price,
                isActive: item.is_active
            }))

            const normalizedBatches = (batchesData || []).map(batch => ({
                id: batch.id,
                itemId: batch.item_id,
                batchNumber: batch.batch_number,
                quantityReceived: batch.quantity_received,
                quantityCurrent: batch.quantity_current,
                unitCostPrice: batch.unit_cost_price,
                expiryDate: batch.expiry_date
            }))

            setPharmacyItems(normalizedItems)
            setInvBatches(normalizedBatches)

            // Initialize editable balances
            const defaultYearEndExpiry = `${fiscalYear}-12-31`
            const balanceMap = {}
            normalizedItems.forEach(item => {
                const match = normalizedBatches.find(
                    b => b.itemId === item.id && b.batchNumber.includes('SALDO-AWAL')
                )
                balanceMap[item.id] = {
                    quantity: match ? match.quantityReceived : 0,
                    unitCost: match ? match.unitCostPrice : 0,
                    expiryDate: match?.expiryDate ? String(match.expiryDate).split('T')[0] : defaultYearEndExpiry,
                }
            })
            setEditableBalances(balanceMap)
        } catch (error) {
            console.error('[loadData] Error:', error)
            toast.error(`Gagal memuat data: ${error.message}`)
        } finally {
            setLoading(false)
        }
    }

    // Filters items by search query
    const filteredItems = useMemo(() => {
        const q = searchTerm.toLowerCase()
        return pharmacyItems.filter(
            item =>
                item.itemName.toLowerCase().includes(q) ||
                (item.itemCode || '').toLowerCase().includes(q) ||
                (item.skuCode || '').toLowerCase().includes(q)
        )
    }, [pharmacyItems, searchTerm])

    const handleQtyChange = (itemId, val) => {
        if (lockedItemIds.has(itemId)) {
            toast.error('Item ini sudah memiliki data saldo awal/transaksi sehingga tidak dapat ditimpa.')
            return
        }
        setTouchedItemIds(prev => new Set([...prev, itemId]))
        setEditableBalances(prev => {
            const current = prev[itemId] || { quantity: 0, unitCost: 0 }
            let parsedQty = val
            if (val !== '') {
                const num = parseInt(val, 10)
                parsedQty = isNaN(num) ? 0 : Math.max(0, num)
            }
            return {
                ...prev,
                [itemId]: {
                    ...current,
                    quantity: parsedQty,
                },
            }
        })
    }

    const handleCostChange = (itemId, val) => {
        if (lockedItemIds.has(itemId)) {
            toast.error('Item ini sudah memiliki data saldo awal/transaksi sehingga HPP tidak dapat ditimpa.')
            return
        }
        setTouchedItemIds(prev => new Set([...prev, itemId]))
        setEditableBalances(prev => {
            const current = prev[itemId] || { quantity: 0, unitCost: 0 }
            let parsedCost = val
            if (val !== '') {
                const num = parseFloat(val)
                parsedCost = isNaN(num) ? 0 : Math.max(0, num)
            }
            return {
                ...prev,
                [itemId]: {
                    ...current,
                    unitCost: parsedCost,
                },
            }
        })
    }

    const handleFiscalYearChange = (newYear) => {
        const yr = Number(newYear) || new Date().getFullYear()
        const newDefaultExpiry = `${yr}-12-31`
        setFiscalYear(yr)
        // Perbarui tanggal ED default menjadi 31 Desember tahun terpilih untuk item yang belum terkunci & belum memiliki batch tersimpan
        setEditableBalances(prev => {
            const next = { ...prev }
            Object.keys(next).forEach(itemId => {
                if (lockedItemIds.has(itemId)) return
                const hasExistingBatch = invBatches.some(b => b.itemId === itemId && b.batchNumber.includes('SALDO-AWAL'))
                if (!hasExistingBatch) {
                    next[itemId] = { ...next[itemId], expiryDate: newDefaultExpiry }
                }
            })
            return next
        })
    }

    const handleExpiryChange = (itemId, val) => {
        if (lockedItemIds.has(itemId)) {
            toast.error('Item ini sudah memiliki data saldo awal/transaksi sehingga tanggal kadaluarsa tidak dapat ditimpa.')
            return
        }
        setTouchedItemIds(prev => new Set([...prev, itemId]))
        setEditableBalances(prev => {
            const current = prev[itemId] || { quantity: 0, unitCost: 0, expiryDate: `${fiscalYear}-12-31` }
            return {
                ...prev,
                [itemId]: {
                    ...current,
                    expiryDate: val || `${fiscalYear}-12-31`,
                },
            }
        })
    }

    // Save functionality — HANYA mengisi baris yang belum memiliki data/transaksi (tidak menimpa data yang sudah ada)
    const saveToDatabase = async (balancesMapToSave = editableBalances, { skippedFromImport = 0 } = {}) => {
        setSaving(true)
        const targetYear = Number(fiscalYear) || new Date().getFullYear()
        const openingDate = `${targetYear}-01-01`
        const openingIso = `${targetYear}-01-01T00:00:00.000Z`
        const defaultExpiryDate = `${targetYear}-12-31`

        // Notifikasi langsung saat proses penyimpanan dimulai
        const savingToastId = toast.loading('Sedang menyimpan saldo awal item ke database & menyinkronkan tabel terkait...')
        setSaveNotice({
            type: 'info',
            title: 'Sedang Menyimpan Data...',
            message: 'Memverifikasi baris yang belum memiliki data/transaksi, menyimpan ke Kartu Stok, dan menyinkronkan ke Saldo Awal Laporan Keuangan...'
        })

        const insertedBatchIds = []
        try {
            // 1. Verifikasi segar langsung ke database agar baris yang sudah ada data/transaksinya PASTI tidak ditimpa
            const [
                { data: freshBatches, error: freshBatchErr },
                { data: freshLedger, error: freshLedgerErr },
                { data: paidBillings },
            ] = await Promise.all([
                supabase.from('inventory_batches').select('id, item_id, batch_number, grn_reference, quantity_received, unit_cost_price'),
                supabase.from('stock_ledger_cards').select('item_id, transaction_type, reference_number, reference_id'),
                supabase.from('patient_billings').select('id, billing_number').eq('status', 'PAID'),
            ])

            if (freshBatchErr) throw freshBatchErr
            if (freshLedgerErr) throw freshLedgerErr

            const paidBillingKeys = new Set()
            ;(paidBillings || []).forEach(b => {
                if (b.id) paidBillingKeys.add(b.id)
                if (b.billing_number) paidBillingKeys.add(b.billing_number)
            })

            const freshProtectedItemIds = new Set()
            ;(freshBatches || []).forEach(b => {
                if (b.item_id) freshProtectedItemIds.add(b.item_id)
            })
            ;(freshLedger || []).forEach(t => {
                if (!t.item_id) return
                const transType = String(t.transaction_type || '').toUpperCase()
                if (transType === 'BILLING' || transType === 'PATIENT_SALE') {
                    if (paidBillingKeys.has(t.reference_number) || paidBillingKeys.has(t.reference_id)) {
                        freshProtectedItemIds.add(t.item_id)
                    }
                } else {
                    freshProtectedItemIds.add(t.item_id)
                }
            })

            // 2. Saring HANYA baris yang belum punya data/transaksi dan memiliki Qty > 0
            let skippedExistingCount = skippedFromImport
            const entriesToInsert = []

            for (const [itemId, val] of Object.entries(balancesMapToSave)) {
                const qty = Number(val?.quantity) || 0
                const unitCost = Number(val?.unitCost) || 0
                const expiryDate = val?.expiryDate || defaultExpiryDate

                if (freshProtectedItemIds.has(itemId)) {
                    // Jangan timpa baris yang sudah memiliki saldo awal atau transaksi
                    if (balancesMapToSave !== editableBalances && qty > 0) {
                        skippedExistingCount++
                    }
                    continue
                }

                if (qty <= 0) continue

                const pharmacyItem = pharmacyItems.find(p => p.id === itemId)
                if (!pharmacyItem) continue

                entriesToInsert.push({
                    itemId,
                    pharmacyItem,
                    quantity: qty,
                    unitCost,
                    expiryDate,
                })
            }

            if (entriesToInsert.length === 0) {
                const infoMsg = skippedExistingCount > 0
                    ? `Tidak ada baris baru yang disimpan. ${skippedExistingCount} item yang sudah memiliki data/transaksi dilewati agar tidak ditimpa.`
                    : 'Tidak ada baris baru dengan Qty > 0 untuk disimpan. Baris yang sudah memiliki data/transaksi tidak ditimpa.'
                toast.dismiss(savingToastId)
                toast(infoMsg, { icon: 'ℹ️', duration: 4500 })
                setSaveNotice({
                    type: 'warning',
                    title: 'Tidak Ada Data Baru untuk Disimpan',
                    message: infoMsg,
                })
                return false
            }

            // 3. Siapkan payload batch insert untuk inventory_batches & stock_ledger_cards
            const batchesPayload = []
            const ledgerPayload = []

            for (const item of entriesToInsert) {
                const batchId = uuidv4()
                insertedBatchIds.push(batchId)
                const sellingPrice = Number(item.pharmacyItem.sellingPrice || item.pharmacyItem.selling_price || (item.unitCost * 1.25))
                const batchNumber = `SALDO-AWAL-${item.pharmacyItem.itemCode || item.pharmacyItem.id.substring(0, 8)}`

                batchesPayload.push({
                    id: batchId,
                    item_id: item.itemId,
                    batch_number: batchNumber,
                    expiry_date: item.expiryDate || defaultExpiryDate,
                    manufacture_date: openingDate,
                    unit_cost_price: item.unitCost,
                    selling_price: sellingPrice,
                    quantity_received: item.quantity,
                    quantity_current: item.quantity,
                    grn_reference: 'SALDO-AWAL',
                    supplier_name: 'Saldo Awal Sistem',
                    received_at: openingIso,
                    created_at: openingIso,
                })

                ledgerPayload.push({
                    id: uuidv4(),
                    batch_id: batchId,
                    item_id: item.itemId,
                    transaction_type: 'SALDO_AWAL',
                    reference_id: batchId,
                    reference_number: 'SALDO-AWAL',
                    quantity_in: item.quantity,
                    quantity_out: 0,
                    balance_after: item.quantity,
                    unit_cost: item.unitCost,
                    total_value: item.quantity * item.unitCost,
                    notes: 'Saldo awal persediaan item',
                    logged_at: openingIso,
                })
            }

            // Insert dalam chunk per 50 baris untuk keamanan & kecepatan
            const CHUNK_SIZE = 50
            for (let i = 0; i < batchesPayload.length; i += CHUNK_SIZE) {
                const chunk = batchesPayload.slice(i, i + CHUNK_SIZE)
                const { error: batchError } = await supabase
                    .from('inventory_batches')
                    .insert(chunk)
                if (batchError) throw batchError
            }

            try {
                for (let i = 0; i < ledgerPayload.length; i += CHUNK_SIZE) {
                    const chunk = ledgerPayload.slice(i, i + CHUNK_SIZE)
                    const { error: ledgerErr } = await supabase
                        .from('stock_ledger_cards')
                        .insert(chunk)
                    if (ledgerErr) throw ledgerErr
                }
            } catch (ledgerInsertError) {
                // Rollback batch yang baru disisipkan jika insert kartu stok gagal
                if (insertedBatchIds.length > 0) {
                    await supabase.from('inventory_batches').delete().in('id', insertedBatchIds)
                }
                throw ledgerInsertError
            }

            const savedCount = entriesToInsert.length
            const newlySavedValue = entriesToInsert.reduce((sum, it) => sum + (it.quantity * it.unitCost), 0)

            // 4. Integrasi Penuh dengan Laporan Keuangan (opening_balances)
            // Hitung ulang total saldo awal per akun COA persediaan (1-13%) dari SELURUH batch SALDO-AWAL aktual di DB
            const { data: allSaldoAwalBatches, error: saFetchErr } = await supabase
                .from('inventory_batches')
                .select('item_id, batch_number, grn_reference, quantity_received, unit_cost_price')
                .or('batch_number.ilike.%SALDO-AWAL%,grn_reference.eq.SALDO-AWAL')

            if (saFetchErr) throw saFetchErr

            const { data: validInvCOA, error: coaErr } = await supabase
                .from('chart_of_accounts')
                .select('account_code')
                .like('account_code', '1-13%')
                .eq('is_header', false)

            if (coaErr) throw coaErr

            const validCodes = new Set((validInvCOA || []).map(c => c.account_code))
            const defaultInvCode = validCodes.has('1-13-001') ? '1-13-001' : (Array.from(validCodes)[0] || '1-13-001')

            const balanceByAccount = {}
            validCodes.forEach(c => { balanceByAccount[c] = 0 })

            let totalInventoryValue = 0
            for (const b of (allSaldoAwalBatches || [])) {
                const qty = Number(b.quantity_received) || 0
                const cost = Number(b.unit_cost_price) || 0
                const lineVal = qty * cost
                if (lineVal <= 0) continue
                totalInventoryValue += lineVal

                const pItem = pharmacyItems.find(p => p.id === b.item_id)
                let acc = pItem?.coaInventoryCode
                if (!acc || !validCodes.has(acc)) {
                    if (pItem?.category === 'GENERIK' || pItem?.category === 'OBAT_GENERIK') {
                        acc = validCodes.has('1-13-002') ? '1-13-002' : defaultInvCode
                    } else if (pItem?.category === 'BHP' || pItem?.category === 'PEMAKAIAN BHP') {
                        acc = validCodes.has('1-13-003') ? '1-13-003' : defaultInvCode
                    } else if (pItem?.category === 'RUMAH_TANGGA') {
                        acc = validCodes.has('1-13-004') ? '1-13-004' : defaultInvCode
                    } else if (pItem?.category === 'VAKSIN') {
                        acc = validCodes.has('1-13-005') ? '1-13-005' : defaultInvCode
                    } else {
                        acc = defaultInvCode
                    }
                }
                balanceByAccount[acc] = (balanceByAccount[acc] || 0) + lineVal
            }

            const branchId = activeBranchId || branches?.[0]?.id || 'f265df27-e277-4775-8b1d-5f28e585599a'

            // Sinkronkan setiap akun persediaan ke tabel opening_balances via upsert
            const openingBalanceRows = Object.entries(balanceByAccount).map(([accCode, totalVal]) => ({
                branch_id: branchId,
                account_code: accCode,
                fiscal_year: targetYear,
                opening_date: openingDate,
                opening_balance: totalVal,
                description: 'Saldo awal persediaan farmasi (Otomatis dari Saldo Awal Item)',
                updated_at: new Date().toISOString()
            }))

            if (openingBalanceRows.length > 0) {
                const { error: obErr } = await supabase
                    .from('opening_balances')
                    .upsert(openingBalanceRows, { onConflict: 'account_code,branch_id,fiscal_year' })

                if (obErr) {
                    console.error('[opening_balances upsert error]:', obErr)
                    throw obErr
                }
            }

            // 5. Catat di audit_logs & sinkronkan seluruh state aplikasi
            if (logActivity) {
                logActivity(
                    'SAVE_INVENTORY_OPENING_BALANCE',
                    'INVENTORY',
                    `Menyimpan ${savedCount} item saldo awal baru (nilai baru ${fmtIDR(newlySavedValue)}, total persediaan ${fmtIDR(totalInventoryValue)}) untuk tahun fiskal ${targetYear}.`
                )
            }

            setTouchedItemIds(new Set())

            // Sinkronkan seluruh data in-memory di useStore agar halaman lain langsung ter-update
            if (refreshAll) {
                await refreshAll()
            }
            await loadData()

            const successMsg = `Berhasil menyimpan ${savedCount} item saldo awal baru (nilai tambahan ${fmtIDR(newlySavedValue)}, total saldo awal persediaan ${fmtIDR(totalInventoryValue)} per 1 Januari ${targetYear}).${skippedExistingCount > 0 ? ` ${skippedExistingCount} baris yang sudah memiliki data/transaksi dilewati agar tidak ditimpa.` : ''} Terintegrasi dengan Batch Inventaris, Kartu Stok, dan Laporan Keuangan.`

            toast.success(successMsg, { id: savingToastId, duration: 6000 })
            setSaveNotice({
                type: 'success',
                title: `Berhasil Menyimpan ${savedCount} Item Saldo Awal`,
                message: successMsg,
            })
            return true
        } catch (error) {
            console.error('[handleSave] Error:', error)
            const errMsg = `Gagal menyimpan ke database: ${error.message}`
            toast.error(errMsg, { id: savingToastId, duration: 6000 })
            setSaveNotice({
                type: 'error',
                title: 'Gagal Menyimpan Saldo Awal',
                message: errMsg,
            })
            return false
        } finally {
            setSaving(false)
        }
    }

    const handleSave = () => {
        saveToDatabase()
    }

    // Unduh Template Impor Excel
    const downloadTemplate = () => {
        try {
            let templateRows = []
            if (pharmacyItems.length > 0) {
                templateRows = pharmacyItems.map(item => {
                    const balance = editableBalances[item.id] || { quantity: 0, unitCost: 0 }
                    return {
                        'KODE ITEM': item.itemCode || '',
                        'NAMA ITEM': item.itemName || '',
                        'KATEGORI': CAT_LABELS[item.category] || item.category || '',
                        'SATUAN': item.baseUnit || 'Pcs',
                        'QTY SALDO AWAL': balance.quantity || 0,
                        'HPP PER UNIT': balance.unitCost || 0,
                    }
                })
            } else {
                templateRows = [
                    { 'KODE ITEM': 'PAT-0001', 'NAMA ITEM': 'SANMOL 500 MG TAB', 'KATEGORI': 'BRANDED', 'SATUAN': 'TABLET', 'QTY SALDO AWAL': 100, 'HPP PER UNIT': 5000 },
                    { 'KODE ITEM': 'GEN-0001', 'NAMA ITEM': 'LORATADIN 10 MG TAB', 'KATEGORI': 'GENERIK', 'SATUAN': 'TABLET', 'QTY SALDO AWAL': 50, 'HPP PER UNIT': 1500 },
                    { 'KODE ITEM': 'BHP-0001', 'NAMA ITEM': 'MASKER BEDAH EARLOP', 'KATEGORI': 'BHP', 'SATUAN': 'ALKES', 'QTY SALDO AWAL': 200, 'HPP PER UNIT': 1200 },
                ]
            }

            const ws = XLSX.utils.json_to_sheet(templateRows)
            ws['!cols'] = [16, 36, 16, 12, 18, 18].map(w => ({ wch: w }))
            const wb = XLSX.utils.book_new()
            XLSX.utils.book_append_sheet(wb, ws, 'Saldo Awal Item')
            XLSX.writeFile(wb, 'Template_Saldo_Awal_Item_Inventory.xlsx')
            toast.success('Template Saldo Awal Item berhasil diunduh.')
        } catch (error) {
            console.error('[downloadTemplate] Error:', error)
            toast.error(`Gagal mengunduh template: ${error.message}`)
        }
    }

    // Parse import file Excel/CSV
    const handleFileChange = (e) => {
        const file = e.target.files?.[0]
        if (!file) return

        const reader = new FileReader()
        reader.onload = (ev) => {
            try {
                const data = new Uint8Array(ev.target.result)
                const wb = XLSX.read(data, { type: 'array' })
                const firstSheetName = wb.SheetNames[0]
                const sheet = wb.Sheets[firstSheetName]
                const rawRows = XLSX.utils.sheet_to_json(sheet, { defval: '' })

                if (rawRows.length === 0) {
                    toast.error('File Excel/CSV kosong.')
                    return
                }

                const parsed = []
                const errs = []

                rawRows.forEach((row, i) => {
                    const rowNum = i + 2
                    const code = String(row['KODE ITEM'] || row['KODE'] || row['Kode Item'] || row['Kode'] || row['SKU'] || '').trim()
                    const name = String(row['NAMA ITEM'] || row['NAMA'] || row['Nama Item'] || row['Nama'] || row['NAMA SEDIAAN FARMASI'] || '').trim()
                    const qtyRaw = row['QTY SALDO AWAL'] ?? row['KUANTITAS'] ?? row['QTY'] ?? row['Qty'] ?? row['Jumlah'] ?? 0
                    const costRaw = row['HPP PER UNIT'] ?? row['HARGA POKOK'] ?? row['HPP'] ?? row['Hpp'] ?? row['Harga Pokok'] ?? row['Unit Cost'] ?? 0

                    const qty = Math.max(0, parseInt(qtyRaw) || 0)
                    const unitCost = Math.max(0, parseFloat(costRaw) || 0)

                    if (!code && !name) return

                    let matchedItem = null
                    if (code) {
                        matchedItem = pharmacyItems.find(p => (p.itemCode || '').toLowerCase() === code.toLowerCase() || (p.skuCode || '').toLowerCase() === code.toLowerCase())
                    }
                    if (!matchedItem && name) {
                        matchedItem = pharmacyItems.find(p => p.itemName.toLowerCase() === name.toLowerCase())
                    }

                    if (!matchedItem) {
                        errs.push(`Baris ${rowNum}: Item '${code || name}' tidak ditemukan di Master Item Inventory.`)
                    }

                    const isProtected = matchedItem ? lockedItemIds.has(matchedItem.id) : false
                    parsed.push({
                        rowNum,
                        code: code || matchedItem?.itemCode || '—',
                        name: name || matchedItem?.itemName || '—',
                        matchedItem,
                        quantity: qty,
                        unitCost,
                        totalValue: qty * unitCost,
                        isProtected,
                        status: !matchedItem ? 'invalid' : (isProtected ? 'skipped' : 'valid')
                    })
                })

                setImportRows(parsed)
                setImportErrs(errs)
                setImportModal(true)
            } catch (err) {
                console.error('[handleFileChange] Error:', err)
                toast.error(`Gagal membaca file: ${err.message}`)
            }
        }
        reader.readAsArrayBuffer(file)
        e.target.value = ''
    }

    // Execute Import and auto save to DB (HANYA untuk baris yang belum ada data/transaksi)
    const executeImport = async () => {
        const importableRows = importRows.filter(r => r.matchedItem && !r.isProtected && !lockedItemIds.has(r.matchedItem.id) && r.quantity > 0)
        const skippedRowsCount = importRows.filter(r => r.matchedItem && (r.isProtected || lockedItemIds.has(r.matchedItem.id)) && r.quantity > 0).length

        if (importableRows.length === 0) {
            toast.error(
                skippedRowsCount > 0
                    ? `Semua ${skippedRowsCount} item yang diimpor sudah memiliki data/transaksi dan tidak akan ditimpa.`
                    : 'Tidak ada baris saldo awal baru dengan Qty > 0 yang valid untuk diimpor.'
            )
            return
        }

        setImporting(true)
        try {
            const defaultExpiryDate = `${Number(fiscalYear) || new Date().getFullYear()}-12-31`
            const updatedMap = { ...editableBalances }
            importableRows.forEach(r => {
                updatedMap[r.matchedItem.id] = {
                    ...updatedMap[r.matchedItem.id],
                    quantity: r.quantity,
                    unitCost: r.unitCost,
                    expiryDate: updatedMap[r.matchedItem.id]?.expiryDate || defaultExpiryDate,
                }
            })
            setEditableBalances(updatedMap)

            const success = await saveToDatabase(updatedMap, { skippedFromImport: skippedRowsCount })
            if (success) {
                setImportModal(false)
                setImportRows([])
                setImportErrs([])
            }
        } catch (error) {
            console.error('[executeImport] Error:', error)
            toast.error(`Gagal memproses impor: ${error.message}`)
        } finally {
            setImporting(false)
        }
    }

    // Unduh Laporan Saldo Awal
    const downloadReport = () => {
        try {
            const reportRows = pharmacyItems
                .map(item => {
                    const balance = editableBalances[item.id] || { quantity: 0, unitCost: 0 }
                    return {
                        'Kode Barang': item.itemCode || '—',
                        'Nama Item': item.itemName,
                        'SKU': item.skuCode || '—',
                        'Kategori': CAT_LABELS[item.category] || item.category,
                        'Satuan': item.baseUnit,
                        'Kuantitas (Qty)': balance.quantity,
                        'HPP / Unit (Rp)': balance.unitCost,
                        'Total Nilai (Rp)': balance.quantity * balance.unitCost
                    }
                })

            const ws = XLSX.utils.json_to_sheet(reportRows)
            ws['!cols'] = [16, 36, 16, 16, 12, 16, 18, 20].map(w => ({ wch: w }))
            const wb = XLSX.utils.book_new()
            XLSX.utils.book_append_sheet(wb, ws, 'Laporan Saldo Awal')
            XLSX.writeFile(wb, `Laporan_Saldo_Awal_Item_${new Date().toISOString().split('T')[0]}.xlsx`)
            toast.success('Laporan Saldo Awal Item berhasil diunduh.')
        } catch (error) {
            console.error('[downloadReport] Error:', error)
            toast.error(`Gagal mengunduh laporan: ${error.message}`)
        }
    }

    const grandTotalValue = useMemo(() => {
        return Object.values(editableBalances).reduce((acc, curr) => {
            const q = Number(curr?.quantity) || 0
            const c = Number(curr?.unitCost) || 0
            return acc + (q * c)
        }, 0)
    }, [editableBalances])

    const filledCount = useMemo(() => {
        return Object.entries(editableBalances).filter(([id, b]) => {
            return (Number(b?.quantity) || 0) > 0 || invBatches.some(ib => ib.itemId === id && ib.batchNumber.includes('SALDO-AWAL'))
        }).length
    }, [editableBalances, invBatches])

    const totalQty = useMemo(() => {
        return Object.values(editableBalances).reduce((acc, curr) => acc + (Number(curr?.quantity) || 0), 0)
    }, [editableBalances])

    const CAT_LABELS = {
        BRANDED: 'BRANDED',
        GENERIK: 'GENERIK',
        BHP: 'BHP',
        'PEMAKAIAN BHP': 'BHP',
        OBAT_PATEN: 'BRANDED',
        OBAT_GENERIK: 'GENERIK',
        RUMAH_TANGGA: 'RUMAH TANGGA'
    }

    const CAT_COLORS = {
        BRANDED: 'badge-blue',
        GENERIK: 'badge-green',
        BHP: 'badge-purple',
        'PEMAKAIAN BHP': 'badge-purple',
        OBAT_PATEN: 'badge-blue',
        OBAT_GENERIK: 'badge-green',
        RUMAH_TANGGA: 'badge-yellow'
    }

    if (loading) {
        return (
            <div className="flex items-center justify-center h-96 font-sans">
                <div className="text-center">
                    <RefreshCw className="w-8 h-8 animate-spin mx-auto text-primary-600 mb-3" />
                    <p className="text-slate-500 font-sans text-sm">Memuat data saldo awal...</p>
                </div>
            </div>
        )
    }

    return (
        <div className="space-y-5 font-sans">
            {/* Hidden file input */}
            <input
                ref={fileRef}
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={handleFileChange}
                className="hidden"
            />

            {/* Header */}
            <div>
                <h1 className="page-title font-sans">Saldo Awal Item Inventory</h1>
                <p className="text-sm text-slate-400 mt-0.5 font-sans">
                    Input saldo awal kuantitas dan harga pokok per item barang yang tersambung ke kartu stok
                </p>
            </div>

            {/* Sleek Score Cards — Vibrant Solid Colors */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 font-sans">
                <div className="rounded-xl p-3.5 shadow-sm" style={{ background: '#2563EB' }}>
                    <div className="flex items-center justify-between">
                        <div>
                            <p className="text-[11px] font-bold uppercase tracking-wider text-blue-100 font-sans">Total Master Item</p>
                            <p className="text-xl font-extrabold text-white tracking-tight font-sans mt-0.5">
                                {fmtNum(pharmacyItems.length)} <span className="text-xs font-semibold text-blue-200">item</span>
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
                            <p className="text-[11px] font-bold uppercase tracking-wider text-emerald-100 font-sans">Item Terisi Saldo</p>
                            <p className="text-xl font-extrabold text-white tracking-tight font-sans mt-0.5">
                                {fmtNum(filledCount)} <span className="text-xs font-semibold text-emerald-200">item</span>
                            </p>
                        </div>
                        <div className="w-8 h-8 rounded-lg bg-white/20 text-white flex items-center justify-center">
                            <CheckCircle className="w-4 h-4" />
                        </div>
                    </div>
                </div>

                <div className="rounded-xl p-3.5 shadow-sm" style={{ background: '#D97706' }}>
                    <div className="flex items-center justify-between">
                        <div>
                            <p className="text-[11px] font-bold uppercase tracking-wider text-amber-100 font-sans">Total Qty Saldo Awal</p>
                            <p className="text-xl font-extrabold text-white tracking-tight font-sans mt-0.5">
                                {fmtNum(totalQty)} <span className="text-xs font-semibold text-amber-200 font-sans">unit</span>
                            </p>
                        </div>
                        <div className="w-8 h-8 rounded-lg bg-white/20 text-white flex items-center justify-center">
                            <Package className="w-4 h-4" />
                        </div>
                    </div>
                </div>

                <div className="rounded-xl p-3.5 shadow-sm" style={{ background: '#7C3AED' }}>
                    <div className="flex items-center justify-between">
                        <div>
                            <p className="text-[11px] font-bold uppercase tracking-wider text-purple-100 font-sans">Total Nilai Persediaan</p>
                            <p className="text-xl font-extrabold text-white tracking-tight font-sans mt-0.5">
                                {fmtNum(Math.round(grandTotalValue))}
                            </p>
                        </div>
                        <div className="w-8 h-8 rounded-lg bg-white/20 text-white flex items-center justify-center">
                            <TrendingUp className="w-4 h-4" />
                        </div>
                    </div>
                </div>
            </div>

            {/* Action Bar & Search Filter */}
            <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-sm flex flex-wrap items-center justify-between gap-4 font-sans">
                <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
                    <div className="relative w-full max-w-sm">
                        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                            type="text"
                            className="form-input text-xs pl-9 py-2 font-sans"
                            placeholder="Cari kode item, nama barang atau SKU..."
                            value={searchTerm}
                            onChange={(e) => setSearchTerm(e.target.value)}
                        />
                    </div>
                    <div className="flex items-center gap-1.5 bg-blue-50 border border-blue-200 rounded-lg px-2.5 py-1.5">
                        <span className="text-[11px] font-bold text-blue-800 whitespace-nowrap">Tahun Saldo Awal:</span>
                        <select
                            className="bg-white border border-blue-200 rounded px-2 py-0.5 text-xs font-bold text-blue-900"
                            value={fiscalYear}
                            onChange={(e) => handleFiscalYearChange(e.target.value)}
                            title="Default tanggal kadaluarsa saldo awal otomatis 31 Desember pada tahun terpilih"
                        >
                            {[2024, 2025, 2026, 2027, 2028].map(yr => (
                                <option key={yr} value={yr}>{yr} (ED: 31 Des {yr})</option>
                            ))}
                        </select>
                    </div>
                </div>

                <div className="flex flex-wrap gap-2 items-center">
                    <button
                        type="button"
                        onClick={downloadTemplate}
                        className="btn-orange font-bold text-xs py-2 px-3 flex items-center gap-1.5"
                    >
                        <FileDown className="w-4 h-4" />Unduh Template Impor
                    </button>
                    <button
                        type="button"
                        onClick={() => fileRef.current?.click()}
                        className="btn-emerald font-bold text-xs py-2 px-3 flex items-center gap-1.5"
                    >
                        <Upload className="w-4 h-4" />Impor Data
                    </button>
                    <button
                        type="button"
                        onClick={handleSave}
                        disabled={saving}
                        className="btn-danger-red font-bold text-xs py-2 px-3 flex items-center gap-1.5"
                    >
                        {saving ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                        {saving ? 'Menyimpan...' : 'Simpan Saldo Awal'}
                    </button>
                    <button
                        type="button"
                        onClick={downloadReport}
                        className="bg-red-600 hover:bg-red-700 text-white font-bold text-xs py-2 px-4 rounded-lg shadow-md shadow-red-200/60 flex items-center gap-1.5 font-sans transition-all border-0 cursor-pointer"
                    >
                        <Download className="w-4 h-4" />Unduh Laporan
                    </button>
                    <button className="btn-square-refresh" onClick={loadData} title="Refresh data">
                        <RefreshCw className="w-4 h-4" />
                    </button>
                </div>
            </div>

            {/* Notifikasi Proses & Hasil Penyimpanan */}
            {saveNotice && (
                <Alert
                    type={saveNotice.type}
                    title={saveNotice.title}
                    message={saveNotice.message}
                    onClose={saving ? undefined : () => setSaveNotice(null)}
                />
            )}

            {/* Main Table */}
            <div className="card font-sans overflow-hidden">
                <div className="w-full">
                    <table className="w-full text-left border-collapse table-auto font-sans">
                        <thead>
                            <tr className="bg-slate-100/80 border-b border-slate-200 text-[11px] font-bold text-slate-700 uppercase tracking-wider font-sans">
                                <th className="py-3 px-3" style={{ width: '110px' }}>Kode</th>
                                <th className="py-3 px-3" style={{ minWidth: '220px' }}>Nama Item</th>
                                <th className="py-3 px-3" style={{ width: '100px' }}>Kategori</th>
                                <th className="py-3 px-3 text-center" style={{ width: '80px' }}>Satuan</th>
                                <th className="py-3 px-3 text-center" style={{ width: '130px' }}>Status Saldo</th>
                                <th className="py-3 px-3 text-center" style={{ width: '135px' }}>Tgl Kadaluarsa (ED)</th>
                                <th className="py-3 px-3 text-right" style={{ width: '120px' }}>Kuantitas (Qty)</th>
                                <th className="py-3 px-3 text-right" style={{ width: '150px' }}>HPP / Unit (Rp)</th>
                                <th className="py-3 px-3 text-right" style={{ width: '150px' }}>Total Nilai (Rp)</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white text-xs font-sans">
                            {filteredItems.length === 0 ? (
                                <tr>
                                    <td colSpan={9} className="text-center py-12 text-slate-400 font-sans">
                                        <Package className="w-8 h-8 mx-auto mb-2 opacity-20" />
                                        <p className="text-xs">{searchTerm ? 'Item tidak ditemukan' : 'Belum ada master item / data kosong'}</p>
                                    </td>
                                </tr>
                            ) : (
                                filteredItems.map(item => {
                                    const hasExistingOpening = existingOpeningItemIds.has(item.id)
                                    const hasTransactions = transactedItemIds.has(item.id)
                                    const isLocked = lockedItemIds.has(item.id)
                                    const stateVal = editableBalances[item.id] || { quantity: 0, unitCost: 0 }
                                    const totalVal = (Number(stateVal.quantity) || 0) * (Number(stateVal.unitCost) || 0)

                                    return (
                                        <tr key={item.id} className={`transition-colors ${isLocked ? 'bg-slate-50/60' : 'hover:bg-slate-50'}`}>
                                            <td className="py-2.5 px-3 font-mono font-bold text-primary-700 whitespace-nowrap">{item.itemCode || '—'}</td>
                                            <td className="py-2.5 px-3">
                                                <div className="font-bold text-slate-900 leading-tight">{item.itemName}</div>
                                                <div className="text-[10px] text-slate-400 font-mono mt-0.5">SKU: {item.skuCode || '—'}</div>
                                            </td>
                                            <td className="py-2.5 px-3 whitespace-nowrap">
                                                <span className={`badge ${CAT_COLORS[item.category] || 'badge-gray'} text-[10px] px-2 py-0.5 font-bold`}>
                                                    {CAT_LABELS[item.category] || item.category}
                                                </span>
                                            </td>
                                            <td className="py-2.5 px-3 text-center text-slate-600 font-medium whitespace-nowrap">{item.baseUnit}</td>
                                            <td className="py-2.5 px-3 text-center whitespace-nowrap">
                                                {hasTransactions ? (
                                                    <span
                                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200"
                                                        title="Item ini sudah memiliki transaksi stok/mutasi sehingga saldo awal terkunci dan tidak akan ditimpa."
                                                    >
                                                        <Lock className="w-3 h-3 text-amber-600" /> Terkunci (Ada Transaksi)
                                                    </span>
                                                ) : hasExistingOpening ? (
                                                    <span
                                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200"
                                                        title="Saldo awal sudah tersimpan di database dan dilindungi agar tidak ditimpa saat menyimpan baris baru."
                                                    >
                                                        <Lock className="w-3 h-3 text-blue-600" /> Tersimpan (Tidak Ditimpa)
                                                    </span>
                                                ) : Number(stateVal.quantity) > 0 ? (
                                                    <span
                                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200"
                                                        title="Baris baru terisi dan siap disimpan ke database."
                                                    >
                                                        <CheckCircle className="w-3 h-3 text-indigo-600" /> Siap Simpan
                                                    </span>
                                                ) : (
                                                    <span
                                                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200"
                                                        title="Item belum memiliki data saldo awal maupun transaksi. Dapat diinput dan disimpan ke sistem."
                                                    >
                                                        <CheckCircle className="w-3 h-3 text-emerald-600" /> Siap Input
                                                    </span>
                                                )}
                                            </td>
                                            <td className="py-2.5 px-3">
                                                <input
                                                    type="date"
                                                    disabled={isLocked}
                                                    className={`form-input text-center font-mono text-xs py-1 px-2 ${
                                                        isLocked
                                                            ? 'bg-slate-100/90 text-slate-400 border-slate-200 cursor-not-allowed select-none'
                                                            : 'focus:ring-primary-500'
                                                    }`}
                                                    value={stateVal.expiryDate || `${fiscalYear}-12-31`}
                                                    onChange={(e) => handleExpiryChange(item.id, e.target.value)}
                                                    title={isLocked ? 'Tanggal kadaluarsa terkunci karena item ini sudah memiliki transaksi berjalan' : `Default akhir tahun: 31 Des ${fiscalYear} (dapat diubah sebelum ada transaksi)`}
                                                />
                                            </td>
                                            <td className="py-2.5 px-3">
                                                <input
                                                    type="number"
                                                    disabled={isLocked}
                                                    className={`form-input text-right font-sans font-bold text-xs py-1 px-2.5 ${
                                                        isLocked
                                                            ? 'bg-slate-100/90 text-slate-400 border-slate-200 cursor-not-allowed select-none'
                                                            : 'focus:ring-primary-500'
                                                    }`}
                                                    value={stateVal.quantity === '' ? '' : (stateVal.quantity ?? 0)}
                                                    onChange={(e) => handleQtyChange(item.id, e.target.value)}
                                                    placeholder="0"
                                                    min="0"
                                                    title={isLocked ? 'Saldo awal terkunci karena item ini sudah memiliki transaksi' : 'Kuantitas saldo awal item'}
                                                />
                                            </td>
                                            <td className="py-2.5 px-3">
                                                <input
                                                    type="number"
                                                    disabled={isLocked}
                                                    className={`form-input text-right font-sans font-bold text-xs py-1 px-2.5 ${
                                                        isLocked
                                                            ? 'bg-slate-100/90 text-slate-400 border-slate-200 cursor-not-allowed select-none'
                                                            : 'focus:ring-primary-500'
                                                    }`}
                                                    value={stateVal.unitCost === '' ? '' : (stateVal.unitCost ?? 0)}
                                                    onChange={(e) => handleCostChange(item.id, e.target.value)}
                                                    placeholder="0"
                                                    min="0"
                                                    step="100"
                                                    title={isLocked ? 'HPP terkunci karena item ini sudah memiliki transaksi' : 'Harga pokok pembelian per unit'}
                                                />
                                            </td>
                                            <td className="py-2.5 px-3 text-right font-sans text-xs font-extrabold text-slate-900 tracking-tight whitespace-nowrap">
                                                {fmtIDR(totalVal)}
                                            </td>
                                        </tr>
                                    )
                                })
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            {/* Import Preview Modal */}
            <Modal
                open={importModal}
                onClose={() => { setImportModal(false); setImportRows([]); setImportErrs([]) }}
                title="Preview Import Saldo Awal Item Inventory"
                size="xl"
                footer={
                    <>
                        <button
                            type="button"
                            className="btn-secondary text-xs px-3.5 py-2 font-bold"
                            onClick={() => { setImportModal(false); setImportRows([]); setImportErrs([]) }}
                            disabled={importing}
                        >
                            Batal
                        </button>
                        <button
                            type="button"
                            className="btn-primary text-xs px-4 py-2 font-bold flex items-center gap-1.5"
                            disabled={importing || importRows.filter(r => r.matchedItem && !r.isProtected && r.quantity > 0).length === 0}
                            onClick={executeImport}
                        >
                            <Upload className="w-3.5 h-3.5" />
                            {importing ? 'Mengimpor...' : `Impor & Simpan (${importRows.filter(r => r.matchedItem && !r.isProtected && r.quantity > 0).length} Item Baru)`}
                        </button>
                    </>
                }
            >
                <div className="space-y-4 text-xs font-sans">
                    {importErrs.length > 0 && (
                        <Alert
                            type="warning"
                            title={`${importErrs.length} Peringatan Ditemukan`}
                            message={importErrs.join(' | ')}
                        />
                    )}
                    {importRows.length > 0 && (
                        <Alert
                            type="info"
                            message={`${importRows.filter(r => r.matchedItem && !r.isProtected && r.quantity > 0).length} item baru siap disimpan ke database. ${importRows.filter(r => r.matchedItem && r.isProtected).length} item yang sudah memiliki data/transaksi akan dilewati agar tidak ditimpa.`}
                        />
                    )}

                    <div className="overflow-x-auto max-h-96 border rounded-lg font-sans">
                        <table className="table-base w-full text-left border-collapse font-sans">
                            <thead className="sticky top-0 bg-slate-100 font-bold text-[11px]">
                                <tr>
                                    <th className="p-2.5">#</th>
                                    <th className="p-2.5">Kode</th>
                                    <th className="p-2.5">Nama Item</th>
                                    <th className="p-2.5 text-right">Qty Impor</th>
                                    <th className="p-2.5 text-right">HPP / Unit</th>
                                    <th className="p-2.5 text-right">Total Nilai</th>
                                    <th className="p-2.5 text-center">Status Matching</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-200 bg-white">
                                {importRows.map((row, idx) => (
                                    <tr key={idx} className={!row.matchedItem ? 'bg-red-50/50' : (row.isProtected ? 'bg-amber-50/40' : 'hover:bg-slate-50')}>
                                        <td className="p-2.5 text-slate-400 font-mono text-[10px]">{row.rowNum}</td>
                                        <td className="p-2.5 font-mono font-bold text-primary-700">{row.code}</td>
                                        <td className="p-2.5 font-bold text-slate-800">
                                            {row.name}
                                            {row.matchedItem && (
                                                <span className="block text-[10px] text-slate-400 font-normal">
                                                    Terhubung ke: {row.matchedItem.itemName} ({row.matchedItem.itemCode})
                                                </span>
                                            )}
                                        </td>
                                        <td className="p-2.5 text-right font-sans font-bold">{fmtNum(row.quantity)}</td>
                                        <td className="p-2.5 text-right font-sans font-bold">{fmtIDR(row.unitCost)}</td>
                                        <td className="p-2.5 text-right font-sans font-extrabold text-slate-900">{fmtIDR(row.totalValue)}</td>
                                        <td className="p-2.5 text-center whitespace-nowrap">
                                            {!row.matchedItem ? (
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-red-100 text-red-700">
                                                    <AlertTriangle className="w-3 h-3" /> Tidak Ditemukan
                                                </span>
                                            ) : row.isProtected ? (
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-700">
                                                    <Lock className="w-3 h-3" /> Dilewati (Ada Data)
                                                </span>
                                            ) : (
                                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-700">
                                                    <CheckCircle className="w-3 h-3" /> Siap Simpan
                                                </span>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            </Modal>
        </div>
    )
}
