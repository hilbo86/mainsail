import type { SensorStatus } from '@/types/moonraker/DevicesRPC'

export interface ServerSensorState {
    /** Sensors keyed by the sensor ID */
    sensors: Record<string, ServerSensor>
}

export interface ServerSensor extends SensorStatus {
    error?: string | null
}
