-- 1. Users
CREATE TABLE Users (
    user_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255),
    email VARCHAR(255) UNIQUE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    role VARCHAR(50) DEFAULT 'user',
    status VARCHAR(50) DEFAULT 'active',
    auth_provider VARCHAR(50),
    provider_id VARCHAR(255),
    last_login TIMESTAMP WITH TIME ZONE
);

-- 2. Device
CREATE TABLE Device (
    device_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES Users(user_id) ON DELETE CASCADE,
    device_type VARCHAR(100),
    os_version VARCHAR(100),
    browser_info VARCHAR(255),
    camera_specs TEXT
);

-- 3. PatientProfile
CREATE TABLE PatientProfile (
    patient_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES Users(user_id) ON DELETE CASCADE,
    date_of_birth DATE,
    gender VARCHAR(50),
    height_cm DECIMAL(5, 2),
    weight_kg DECIMAL(5, 2),
    medical_conditions TEXT,
    baseline_heart_rate INTEGER
);

-- 4. Session
CREATE TABLE Session (
    session_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES Users(user_id) ON DELETE CASCADE,
    patient_id UUID REFERENCES PatientProfile(patient_id) ON DELETE SET NULL,
    device_id UUID REFERENCES Device(device_id) ON DELETE SET NULL,
    start_time TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    end_time TIMESTAMP WITH TIME ZONE,
    session_type VARCHAR(50),
    status VARCHAR(50),
    environment_notes TEXT
);

-- 5. RPPGMeasurement
CREATE TABLE RPPGMeasurement (
    measurement_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID REFERENCES Session(session_id) ON DELETE CASCADE,
    timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    heart_rate_bpm DECIMAL(5, 2),
    hrv_rmssd DECIMAL(5, 2),
    hrv_sdnn DECIMAL(5, 2),
    respiration_rate DECIMAL(5, 2),
    blood_pressure_sys INTEGER,
    blood_pressure_dia INTEGER,
    spo2 DECIMAL(5, 2),
    confidence_score DECIMAL(5, 2)
);

-- 6. SignalQualityMetrics
CREATE TABLE SignalQualityMetrics (
    quality_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    measurement_id UUID UNIQUE REFERENCES RPPGMeasurement(measurement_id) ON DELETE CASCADE,
    lighting_score DECIMAL(5, 2),
    motion_score DECIMAL(5, 2),
    sharpness_score DECIMAL(5, 2),
    overall_quality DECIMAL(5, 2)
);

-- 7. RawSignalData
CREATE TABLE RawSignalData (
    raw_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID REFERENCES Session(session_id) ON DELETE CASCADE,
    timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    bvp_signal_array JSONB, -- Stored as JSON array for flexibility, or BYTEA if binary
    luma_signal_array JSONB
);

-- 8. LivenessCheck
CREATE TABLE LivenessCheck (
    check_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID REFERENCES Session(session_id) ON DELETE CASCADE,
    timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    is_live BOOLEAN NOT NULL,
    liveness_score DECIMAL(5, 2),
    failure_reason TEXT
);

-- 9. Alert
CREATE TABLE Alert (
    alert_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID REFERENCES Session(session_id) ON DELETE CASCADE,
    alert_type VARCHAR(100),
    message TEXT,
    timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    resolved BOOLEAN DEFAULT FALSE
);

-- 10. FallbackEvent
CREATE TABLE FallbackEvent (
    fallback_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID REFERENCES Session(session_id) ON DELETE CASCADE,
    timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    trigger_reason TEXT,
    duration_seconds INTEGER
);

-- 11. CalibrationData
CREATE TABLE CalibrationData (
    cal_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES Users(user_id) ON DELETE CASCADE,
    device_id UUID REFERENCES Device(device_id) ON DELETE CASCADE,
    timestamp TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    skin_tone_profile JSONB,
    camera_matrix JSONB
);
