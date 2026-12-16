import { describe, expect, it, vi } from 'vitest'
import Vue from 'vue'
import Vuex, { Store } from 'vuex'
import { getDefaultState, tempHistory } from '@/store/printer/tempHistory'
import type { PrinterTempHistoryState } from '@/store/printer/tempHistory/types'
import type { RootState } from '@/store/types'
import type { TemperatureStore } from '@/types/moonraker/ServerRPC'
import { getters as printerGetters } from '@/store/printer/getters'
import LaserToolStatusPanel from '@/components/panels/ToolheadControls/LaserToolStatus.vue'
import {
    LaserToolStatus,
    toolControlVisible,
    toolSensorValid,
    toolSensorVisible,
    toolWorkBounds,
} from '@/utils/laserTool'

const ir: LaserToolStatus = {
    detected_tool: 'IR_LASER',
    requested_tool: null,
    power_granted: false,
    profile_calibrated: true,
    blocked_reasons: [],
    temperature_sensors: ['temperature_sensor aux_tool'],
    valid_temperature_sensors: ['temperature_sensor aux_tool'],
    available_controls: ['aux_tool', 'crosshair', 'Y_Laser'],
    ir_z_locked: true,
    z_at_top: true,
    calibrating: false,
    calibration_valid: false,
    applied_offset: [0, 0],
    geometry: { x_min: 0, x_max: 250, y_min: 0, y_max: 240, offset_x: 3, offset_y: -7 },
}

Vue.use(Vuex)

const createHistoryStore = (tool = ir) =>
    new Vuex.Store({
        state: () =>
            ({
                printer: {
                    laser_tool_manager: tool,
                    heaters: {
                        available_sensors: ['temperature_sensor aux_tool', 'temperature_sensor Laser'],
                    },
                    'temperature_sensor aux_tool': { temperature: 42 },
                    'temperature_sensor Laser': { temperature: -120 },
                },
            }) as unknown as RootState,
        getters: {
            'server/getConfigValue': () => () => 2,
            'gui/getDatasetValue': () => () => null,
        },
        modules: { tempHistory: { ...tempHistory, state: getDefaultState() } },
    })

const historyState = (store: Store<unknown>): PrinterTempHistoryState =>
    (store.state as { tempHistory: PrinterTempHistoryState }).tempHistory

describe('laser tool status presentation', () => {
    it('uses only backend attribution and preserves ordinary printer behavior', () => {
        expect(toolSensorVisible(ir, 'temperature_sensor Laser')).toBe(false)
        expect(toolSensorVisible(ir, 'temperature_sensor aux_tool')).toBe(true)
        expect(toolSensorVisible(undefined, 'temperature_sensor Laser')).toBe(true)
        expect(toolSensorVisible(ir, 'temperature_sensor Pumpe')).toBe(true)
        expect(toolSensorValid({ ...ir, valid_temperature_sensors: [] }, 'temperature_sensor aux_tool')).toBe(false)
    })

    it('shows required controls and a running main cooling circuit after a tool change', () => {
        expect(toolControlVisible(ir, 'aux_tool', 0)).toBe(true)
        expect(toolControlVisible(ir, 'laser', 0)).toBe(false)
        expect(toolControlVisible(ir, 'Steckdose_4', 0)).toBe(false)
        expect(toolControlVisible(ir, 'water_pump', 0)).toBe(false)
        expect(toolControlVisible(ir, 'water_pump', 1)).toBe(true)
        expect(toolControlVisible(undefined, 'laser', 0)).toBe(true)
    })

    it('keeps laser controls gated and reports active cooling through the renamed printer getter', () => {
        const store = new Vuex.Store({
            modules: {
                printer: {
                    namespaced: true,
                    state: () => ({
                        laser_tool_manager: ir,
                        'power_output aux_tool': { value: 0 },
                        'power_output laser': { value: 0 },
                        'output_pin water_pump': { value: 1 },
                    }),
                    getters: printerGetters,
                },
            },
        })
        const panel = new LaserToolStatusPanel({ store })
        try {
            expect(panel.coolingActive).toBe(true)
            expect(store.getters['printer/miscellaneous']).toEqual([
                expect.objectContaining({ name: 'aux_tool', controllable: false }),
                expect.objectContaining({ name: 'water_pump', controllable: false }),
            ])
        } finally {
            panel.$destroy()
        }
    })

    it('keeps geometric correction and workpiece zero separate without applying an offset twice', () => {
        expect(toolWorkBounds(ir, [10, 20], [10, 20], true)).toEqual([253, 233])
        const applied = { ...ir, applied_offset: [-3, 7] }
        expect(toolWorkBounds(applied, [7, 27], [10, 20], true)).toEqual([253, 233])
        expect(toolWorkBounds(ir, [30, 40], [10, 20], false)).toEqual([-17, -27])
        expect(toolWorkBounds({ ...ir, profile_calibrated: false }, [], [], true)).toBeNull()
    })

    it('shows measured machine bounds before tool offsets are calibrated', () => {
        const boundsOnly = {
            ...ir,
            profile_calibrated: false,
            profile_bounds_calibrated: true,
            applied_offset: [-3, 7],
            geometry: { ...ir.geometry!, offset_x: null, offset_y: null },
        }
        expect(toolWorkBounds(boundsOnly, [30, 40], [10, 20], true)).toEqual([230, 220])
        expect(toolWorkBounds(boundsOnly, [30, 40], [10, 20], false)).toEqual([-20, -20])
        expect(toolWorkBounds({ ...boundsOnly, profile_bounds_calibrated: false }, [], [], true)).toBeNull()
    })

    it('builds distinct Aux history series and rejects unattributed physical history on reconnect', async () => {
        vi.useFakeTimers()
        vi.stubGlobal('window', { console: { debug: vi.fn() } })
        try {
            const physicalHistory: TemperatureStore = {
                'temperature_sensor aux_tool': { temperatures: [40, 41] },
                'temperature_sensor Laser': { temperatures: [25, 26] },
            }
            Vue.$socket = { request: vi.fn().mockResolvedValue(physicalHistory) } as unknown as typeof Vue.$socket
            const store = createHistoryStore()
            await store.dispatch('tempHistory/init')
            const { series, source } = historyState(store)
            expect(series.map((entry) => entry.name)).toEqual([
                'DREMEL (aux_tool)-temperature',
                'IR_LASER (aux_tool)-temperature',
                'temperature_sensor Laser-temperature',
            ])
            expect(source[0]['IR_LASER (aux_tool)-temperature']).toBeNull()
            expect(source[0]['temperature_sensor Laser-temperature']).toBeNull()
            expect(source[0]).not.toHaveProperty('temperature_sensor aux_tool-temperature')
            expect(physicalHistory['temperature_sensor aux_tool'].temperatures).toEqual([40, 41])
            const selected = store.getters['tempHistory/selectedLegends']
            expect(selected['temperature_sensor Laser-temperature']).toBe(false)
            await store.dispatch('tempHistory/reset')
        } finally {
            vi.useRealTimers()
            vi.unstubAllGlobals()
        }
    })

    it('records each active Aux sample under its backend tool attribution', async () => {
        for (const tool of ['IR_LASER', 'DREMEL']) {
            const store = createHistoryStore({ ...ir, detected_tool: tool })
            await store.dispatch('tempHistory/updateSource')
            const source = historyState(store).source[0]
            expect(source[`${tool} (aux_tool)-temperature`]).toBe(42)
            expect(source[`${tool === 'IR_LASER' ? 'DREMEL' : 'IR_LASER'} (aux_tool)-temperature`]).toBeNull()
            expect(source['temperature_sensor Laser-temperature']).toBeNull()
        }
    })

    it('keeps invalid Aux samples out of the attributed history', async () => {
        const store = createHistoryStore({ ...ir, valid_temperature_sensors: [] })
        await store.dispatch('tempHistory/updateSource')
        expect(historyState(store).source[0]['IR_LASER (aux_tool)-temperature']).toBeNull()
    })
})
