-- ============================================================================
-- Migration Script: Digital House Tax System v2 -> v3
-- Run this ONLY if you already imported the older v2 database/house_tax.sql
-- ============================================================================

USE digital_house_tax;

-- 1. Upgrade users table with phone, active flag, and 5 municipal RBAC roles
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS phone VARCHAR(20) DEFAULT NULL AFTER email,
  ADD COLUMN IF NOT EXISTS is_active TINYINT(1) NOT NULL DEFAULT 1 AFTER role;

ALTER TABLE users
  MODIFY COLUMN role ENUM('super_admin', 'municipal_officer', 'tax_inspector', 'cashier', 'citizen') NOT NULL DEFAULT 'citizen';

UPDATE users SET role = 'super_admin' WHERE role = 'admin';

-- 2. Create tax_rules table
CREATE TABLE IF NOT EXISTS tax_rules (
  id INT PRIMARY KEY DEFAULT 1,
  municipality_name VARCHAR(160) NOT NULL DEFAULT 'Municipal Corporation — Department of Revenue & Property Tax',
  usage_rates_json TEXT NOT NULL,
  construction_multipliers_json TEXT NOT NULL,
  floor_increment_pct DECIMAL(5,2) NOT NULL DEFAULT 15.00,
  water_cess_pct DECIMAL(5,2) NOT NULL DEFAULT 12.00,
  fire_cess_pct DECIMAL(5,2) NOT NULL DEFAULT 5.00,
  self_occupied_rebate_pct DECIMAL(5,2) NOT NULL DEFAULT 10.00,
  late_penalty_pct_per_month DECIMAL(5,2) NOT NULL DEFAULT 2.00,
  assessment_due_date DATE NOT NULL DEFAULT '2026-06-30',
  updated_by INT DEFAULT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

INSERT INTO tax_rules (
  id, municipality_name, usage_rates_json, construction_multipliers_json,
  floor_increment_pct, water_cess_pct, fire_cess_pct,
  self_occupied_rebate_pct, late_penalty_pct_per_month, assessment_due_date
) VALUES (
  1,
  'Municipal Corporation — Department of Revenue & Property Tax',
  '{"Residential":2.5,"Mixed Use":4.0,"Commercial":6.0,"Industrial":7.5}',
  '{"RCC":1.2,"Semi-Pucca":1.0,"Kutcha":0.7}',
  15.00, 12.00, 5.00, 10.00, 2.00, '2026-06-30'
) ON DUPLICATE KEY UPDATE id = VALUES(id);

-- 3. Upgrade properties table
ALTER TABLE properties
  ADD COLUMN IF NOT EXISTS owner_user_id INT DEFAULT NULL AFTER property_code,
  ADD COLUMN IF NOT EXISTS email VARCHAR(150) DEFAULT NULL AFTER phone,
  ADD COLUMN IF NOT EXISTS zone VARCHAR(60) NOT NULL DEFAULT 'Central Zone' AFTER ward,
  ADD COLUMN IF NOT EXISTS property_usage VARCHAR(60) NOT NULL DEFAULT 'Self-Occupied' AFTER property_type,
  ADD COLUMN IF NOT EXISTS exemption_category VARCHAR(60) NOT NULL DEFAULT 'None' AFTER self_occupied,
  ADD COLUMN IF NOT EXISTS base_tax INT NOT NULL DEFAULT 0 AFTER exemption_category,
  ADD COLUMN IF NOT EXISTS rebate_amount INT NOT NULL DEFAULT 0 AFTER base_tax,
  ADD COLUMN IF NOT EXISTS penalty_amount INT NOT NULL DEFAULT 0 AFTER rebate_amount,
  ADD COLUMN IF NOT EXISTS property_status ENUM('Active', 'Pending Verification', 'Under Appeal', 'Archived') NOT NULL DEFAULT 'Active' AFTER tax_breakdown_json,
  ADD COLUMN IF NOT EXISTS due_date DATE NOT NULL DEFAULT '2026-06-30' AFTER status,
  ADD COLUMN IF NOT EXISTS registered_at DATE NOT NULL DEFAULT '2026-04-01' AFTER due_date;

ALTER TABLE properties
  MODIFY COLUMN status ENUM('Pending', 'Paid', 'Overdue') NOT NULL DEFAULT 'Pending';

-- 4. Upgrade payments table
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS transaction_id VARCHAR(60) DEFAULT NULL AFTER receipt_no,
  ADD COLUMN IF NOT EXISTS assessment_year VARCHAR(20) NOT NULL DEFAULT '2026-27' AFTER transaction_id,
  ADD COLUMN IF NOT EXISTS base_tax_paid INT NOT NULL DEFAULT 0 AFTER assessment_year,
  ADD COLUMN IF NOT EXISTS rebate_applied INT NOT NULL DEFAULT 0 AFTER base_tax_paid,
  ADD COLUMN IF NOT EXISTS penalty_paid INT NOT NULL DEFAULT 0 AFTER rebate_applied,
  ADD COLUMN IF NOT EXISTS gateway_mode ENUM('sandbox', 'counter') NOT NULL DEFAULT 'sandbox' AFTER payment_method,
  ADD COLUMN IF NOT EXISTS gateway_status ENUM('verified') NOT NULL DEFAULT 'verified' AFTER gateway_mode,
  ADD COLUMN IF NOT EXISTS collected_by VARCHAR(100) DEFAULT NULL AFTER remarks;

UPDATE payments SET transaction_id = CONCAT('TXN-MIG-', id, '-', receipt_no) WHERE transaction_id IS NULL;

-- 5. Create new supporting tables
CREATE TABLE IF NOT EXISTS property_ownership_history (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  previous_owner VARCHAR(120) NOT NULL,
  new_owner VARCHAR(120) NOT NULL,
  transfer_reason VARCHAR(255) DEFAULT NULL,
  changed_by VARCHAR(100) NOT NULL,
  changed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ownership_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS property_documents (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  doc_type VARCHAR(80) NOT NULL,
  file_name VARCHAR(200) NOT NULL,
  mime_type VARCHAR(100) NOT NULL,
  file_size INT NOT NULL DEFAULT 0,
  stored_path VARCHAR(255) NOT NULL,
  uploaded_by VARCHAR(100) NOT NULL,
  uploaded_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_docs_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS property_assessments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  assessment_year VARCHAR(20) NOT NULL,
  assessed_amount INT NOT NULL,
  rebate_amount INT NOT NULL DEFAULT 0,
  penalty_amount INT NOT NULL DEFAULT 0,
  breakdown_json TEXT NOT NULL,
  assessed_by VARCHAR(100) NOT NULL,
  assessed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_assessments_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS grievances (
  id INT AUTO_INCREMENT PRIMARY KEY,
  application_no VARCHAR(40) NOT NULL UNIQUE,
  property_code VARCHAR(30) NOT NULL,
  submitted_by_user_id INT DEFAULT NULL,
  applicant_name VARCHAR(120) NOT NULL,
  request_type ENUM('Grievance / Complaint', 'Tax Correction Request', 'Assessment Appeal') NOT NULL,
  subject VARCHAR(180) NOT NULL,
  description TEXT NOT NULL,
  status ENUM('Submitted', 'Under Review', 'Resolved', 'Rejected') NOT NULL DEFAULT 'Submitted',
  officer_remarks VARCHAR(255) DEFAULT NULL,
  handled_by VARCHAR(100) DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS audit_logs (
  id INT AUTO_INCREMENT PRIMARY KEY,
  actor_user_id INT DEFAULT NULL,
  actor_username VARCHAR(80) NOT NULL,
  actor_role VARCHAR(40) NOT NULL,
  action_type VARCHAR(60) NOT NULL,
  entity_type VARCHAR(60) NOT NULL,
  entity_id VARCHAR(60) NOT NULL,
  summary VARCHAR(255) NOT NULL,
  details_json TEXT DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;
