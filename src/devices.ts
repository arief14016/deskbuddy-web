export type DeviceStatus = 'Online' | 'Offline'

export interface Device {
  id: string
  name: string
  status: DeviceStatus
}
