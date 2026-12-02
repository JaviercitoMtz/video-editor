export interface HardwareProfile {
  cpu: string
  logicalCores: number
  memoryGiB: number
  availableGiB: number
  gpu: string
  nvenc: boolean
  encoderDetail: string
  threads: number
  filterThreads: number
}
