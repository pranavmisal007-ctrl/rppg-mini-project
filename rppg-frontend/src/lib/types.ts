export interface HealthStats {
  heartRate: number;
  spo2: number;
  hrv: number;
  stressLevel: "Low" | "Moderate" | "High";
}

export interface ActivityItem {
  id: string;
  date: string;
  type: string;
  duration: string;
  result: string;
}

export interface Appointment {
  id: string;
  doctor: string;
  specialty: string;
  date: string;
  time: string;
}

export interface ChartDataPoint {
  date: string;
  value: number;
  secondaryValue?: number;
}
