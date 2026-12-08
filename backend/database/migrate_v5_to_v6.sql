-- ============================================================================
-- Non-Destructive Migration Script: Digital House Tax System v5 -> v6
-- National Municipal Property Tax Portal (Public Website, Notices, Helpdesk & Workflows)
-- Compatible with MySQL 5.7+, MySQL 8.0+, and MariaDB (XAMPP phpMyAdmin)
-- Safe to run on an existing v5 database without deleting or overwriting records.
-- ============================================================================

USE digital_house_tax;

-- 1. Safe Additive Columns on Existing v5 Tables (INFORMATION_SCHEMA guarded)
SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='assessment_number')=0,
  'ALTER TABLE properties ADD COLUMN assessment_number VARCHAR(40) DEFAULT NULL AFTER property_code', 'SELECT 1');
PREPARE s1 FROM @sql; EXECUTE s1; DEALLOCATE PREPARE s1;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='district')=0,
  'ALTER TABLE properties ADD COLUMN district VARCHAR(80) DEFAULT NULL AFTER zone', 'SELECT 1');
PREPARE s2 FROM @sql; EXECUTE s2; DEALLOCATE PREPARE s2;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='land_area_sqft')=0,
  'ALTER TABLE properties ADD COLUMN land_area_sqft INT DEFAULT NULL AFTER area_sqft', 'SELECT 1');
PREPARE s3 FROM @sql; EXECUTE s3; DEALLOCATE PREPARE s3;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='properties' AND COLUMN_NAME='occupancy_classification')=0,
  'ALTER TABLE properties ADD COLUMN occupancy_classification VARCHAR(60) DEFAULT NULL AFTER property_usage', 'SELECT 1');
PREPARE s4 FROM @sql; EXECUTE s4; DEALLOCATE PREPARE s4;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='property_documents' AND COLUMN_NAME='verification_status')=0,
  "ALTER TABLE property_documents ADD COLUMN verification_status ENUM('Pending','Verified','Rejected') NOT NULL DEFAULT 'Pending' AFTER uploaded_at", 'SELECT 1');
PREPARE s5 FROM @sql; EXECUTE s5; DEALLOCATE PREPARE s5;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='property_documents' AND COLUMN_NAME='verified_by')=0,
  'ALTER TABLE property_documents ADD COLUMN verified_by VARCHAR(80) DEFAULT NULL AFTER verification_status', 'SELECT 1');
PREPARE s6 FROM @sql; EXECUTE s6; DEALLOCATE PREPARE s6;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='property_documents' AND COLUMN_NAME='verified_at')=0,
  'ALTER TABLE property_documents ADD COLUMN verified_at DATETIME DEFAULT NULL AFTER verified_by', 'SELECT 1');
PREPARE s7 FROM @sql; EXECUTE s7; DEALLOCATE PREPARE s7;

SET @sql := IF((SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='grievances' AND COLUMN_NAME='pre_deposit_amount')=0,
  'ALTER TABLE grievances ADD COLUMN pre_deposit_amount INT NOT NULL DEFAULT 0 AFTER officer_remarks', 'SELECT 1');
PREPARE s8 FROM @sql; EXECUTE s8; DEALLOCATE PREPARE s8;

-- Expand grievances request_type non-destructively (retains all existing values)
ALTER TABLE grievances
  MODIFY COLUMN request_type ENUM(
    'Grievance / Complaint',
    'Tax Correction Request',
    'Assessment Appeal',
    'Assessment Objection',
    'Mutation Request',
    'Tax Exemption Request'
  ) NOT NULL;

-- Backfill assessment_number cleanly for existing records where NULL
UPDATE properties
SET assessment_number = CONCAT('ASS-', property_code)
WHERE assessment_number IS NULL;

-- 2. Annual Tax Demands & Arrears Ledger
CREATE TABLE IF NOT EXISTS tax_demands (
  id INT AUTO_INCREMENT PRIMARY KEY,
  demand_no VARCHAR(40) NOT NULL UNIQUE,
  property_id INT NOT NULL,
  jurisdiction_id INT DEFAULT NULL,
  rule_version_id INT DEFAULT NULL,
  assessment_year VARCHAR(20) NOT NULL,
  principal_amount INT NOT NULL DEFAULT 0,
  rebate_amount INT NOT NULL DEFAULT 0,
  penalty_amount INT NOT NULL DEFAULT 0,
  interest_amount INT NOT NULL DEFAULT 0,
  net_demand_amount INT NOT NULL,
  paid_amount INT NOT NULL DEFAULT 0,
  due_date DATE NOT NULL,
  status ENUM('Unpaid', 'Partial', 'Paid', 'Overdue') NOT NULL DEFAULT 'Unpaid',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_demands_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Backfill initial annual demands for existing properties cleanly
INSERT INTO tax_demands (
  demand_no, property_id, jurisdiction_id, rule_version_id, assessment_year,
  principal_amount, rebate_amount, penalty_amount, net_demand_amount, paid_amount, due_date, status
)
SELECT
  CONCAT('DMD-', p.assessment_year, '-', p.property_code),
  p.id,
  p.jurisdiction_id,
  p.rule_version_id,
  p.assessment_year,
  p.base_tax,
  p.rebate_amount,
  p.penalty_amount,
  p.total_tax,
  CASE WHEN p.status = 'Paid' THEN p.total_tax ELSE 0 END,
  p.due_date,
  CASE
    WHEN p.status = 'Paid' THEN 'Paid'
    WHEN p.status = 'Overdue' THEN 'Overdue'
    ELSE 'Unpaid'
  END
FROM properties p
LEFT JOIN tax_demands td ON td.property_id = p.id AND td.assessment_year = p.assessment_year
WHERE td.id IS NULL;

-- 3. Property Ownership Mutation Requests (Arrears-Gated)
CREATE TABLE IF NOT EXISTS mutation_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  mutation_no VARCHAR(40) NOT NULL UNIQUE,
  property_id INT NOT NULL,
  property_code VARCHAR(30) NOT NULL,
  requested_by_user_id INT DEFAULT NULL,
  previous_owner VARCHAR(120) NOT NULL,
  proposed_owner VARCHAR(120) NOT NULL,
  proposed_phone VARCHAR(20) DEFAULT NULL,
  proposed_email VARCHAR(150) DEFAULT NULL,
  deed_ref_no VARCHAR(80) NOT NULL,
  transfer_reason VARCHAR(255) NOT NULL,
  arrears_cleared TINYINT(1) NOT NULL DEFAULT 0,
  status ENUM('Submitted', 'Under Review', 'Approved', 'Rejected') NOT NULL DEFAULT 'Submitted',
  officer_remarks VARCHAR(255) DEFAULT NULL,
  handled_by VARCHAR(80) DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_mutation_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
  CONSTRAINT fk_mutation_user FOREIGN KEY (requested_by_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 4. Public Announcements, Circulars & Property Tax Notifications
CREATE TABLE IF NOT EXISTS public_notices (
  id INT AUTO_INCREMENT PRIMARY KEY,
  notice_code VARCHAR(40) NOT NULL UNIQUE,
  jurisdiction_id INT DEFAULT NULL,
  category ENUM('Notification', 'Assessment', 'Payment Due', 'Rebate', 'Rule Amendment', 'Announcement', 'Circular', 'Maintenance') NOT NULL DEFAULT 'Announcement',
  title VARCHAR(200) NOT NULL,
  ref_no VARCHAR(80) NOT NULL,
  issuing_authority VARCHAR(160) NOT NULL,
  summary_text TEXT NOT NULL,
  publication_date DATE NOT NULL,
  effective_date DATE DEFAULT NULL,
  attachment_url VARCHAR(255) DEFAULT NULL,
  verification_status ENUM('OFFICIAL_VERIFIED', 'DEMO_ANNOUNCEMENT') NOT NULL DEFAULT 'DEMO_ANNOUNCEMENT',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_pubnotice_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 5. Taxpayer Show-Cause, Revised Demand & Recovery Notices
CREATE TABLE IF NOT EXISTS municipal_notices (
  id INT AUTO_INCREMENT PRIMARY KEY,
  notice_no VARCHAR(40) NOT NULL UNIQUE,
  property_id INT NOT NULL,
  property_code VARCHAR(30) NOT NULL,
  notice_type ENUM('Show Cause Notice', 'Revised Demand Notice', 'Recovery Notice', 'Speaking Order') NOT NULL,
  subject VARCHAR(180) NOT NULL,
  notice_body TEXT NOT NULL,
  differential_amount INT NOT NULL DEFAULT 0,
  issued_by VARCHAR(80) NOT NULL,
  issued_date DATE NOT NULL,
  due_date DATE DEFAULT NULL,
  taxpayer_reply TEXT DEFAULT NULL,
  replied_at DATETIME DEFAULT NULL,
  status ENUM('Issued', 'Taxpayer Replied', 'Resolved', 'Escalated') NOT NULL DEFAULT 'Issued',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_mnotice_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 6. Payment Gateway Attempt Telemetry (Failed / Cancelled / Duplicate Checks)
CREATE TABLE IF NOT EXISTS payment_attempts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_code VARCHAR(30) NOT NULL,
  transaction_ref VARCHAR(80) DEFAULT NULL,
  gateway_mode ENUM('sandbox', 'counter') NOT NULL DEFAULT 'sandbox',
  payment_method VARCHAR(80) DEFAULT NULL,
  attempt_amount INT NOT NULL DEFAULT 0,
  status ENUM('Failed', 'Cancelled', 'Duplicate Blocked', 'Verified') NOT NULL DEFAULT 'Failed',
  failure_reason VARCHAR(255) NOT NULL,
  attempted_by VARCHAR(80) DEFAULT NULL,
  attempted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- 7. Helpdesk Ticket System (Public & Authenticated Citizen Support)
CREATE TABLE IF NOT EXISTS helpdesk_tickets (
  id INT AUTO_INCREMENT PRIMARY KEY,
  ticket_no VARCHAR(40) NOT NULL UNIQUE,
  user_id INT DEFAULT NULL,
  jurisdiction_id INT DEFAULT NULL,
  requester_name VARCHAR(120) NOT NULL,
  requester_email VARCHAR(150) NOT NULL,
  requester_phone VARCHAR(20) DEFAULT NULL,
  category VARCHAR(60) NOT NULL DEFAULT 'General Inquiry',
  subject VARCHAR(180) NOT NULL,
  description TEXT NOT NULL,
  status ENUM('Open', 'In Progress', 'Resolved', 'Closed') NOT NULL DEFAULT 'Open',
  staff_response TEXT DEFAULT NULL,
  handled_by VARCHAR(80) DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_ticket_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 8. Configurable Masters (Assessment Years, Property Categories, Exemptions & System Settings)
CREATE TABLE IF NOT EXISTS system_masters (
  id INT AUTO_INCREMENT PRIMARY KEY,
  master_type ENUM('assessment_year', 'property_category', 'exemption_category', 'system_setting') NOT NULL,
  master_code VARCHAR(60) NOT NULL,
  master_label VARCHAR(160) NOT NULL,
  config_json TEXT DEFAULT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_master (master_type, master_code)
) ENGINE=InnoDB;

-- Seed Realistic Notices (Explicitly separating Demo Announcements from Cited Reference Information)
INSERT INTO public_notices (
  notice_code, jurisdiction_id, category, title, ref_no, issuing_authority,
  summary_text, publication_date, effective_date, attachment_url, verification_status
) VALUES
  ('NTC-2026-001', NULL, 'Announcement',
   'FY 2026-27 Property Tax Assessment & Prototype Testing Notice (Demo Schedule)',
   'DEMO/ULB/2026/01',
   'Digital House Tax System — Prototype Administration',
   'Property assessment cycle 2026-27 is open for multi-jurisdiction prototype testing across UAV, Capital Value (CV), and Annual Rental Value (ARV) configurations. Demo preset rates are non-statutory.',
   '2026-04-01', '2026-04-01', NULL, 'DEMO_ANNOUNCEMENT'),
  ('NTC-2026-002', (SELECT id FROM jurisdictions WHERE jurisdiction_code = 'KA-BLR-BBMP' LIMIT 1), 'Rebate',
   'Bengaluru BBMP Reference: 5% Early Lump-Sum Property Tax Rebate & SAS UAV Reference',
   'BBMP-ACT-2020-SEC144-REF',
   'Verified Public Portal Reference (bbmptax.karnataka.gov.in)',
   'Under Section 144 of the BBMP Act, 2020 and SAS portal notifications, lump-sum annual payment within the notified early window (commonly extended up to May 31 per Government notifications) carries a 5% rebate, with 24% statutory cesses on base tax. Verify current assessment-year circulars directly on bbmptax.karnataka.gov.in.',
   '2026-04-05', '2026-04-01', 'https://bbmptax.karnataka.gov.in', 'OFFICIAL_VERIFIED'),
  ('NTC-2026-003', NULL, 'Payment Due',
   'Sample Municipal Payment Schedule & Overdue Late Interest Alert (Demo Data)',
   'DEMO/REV/2026/14',
   'Revenue & Property Tax Wing (Demo ULB)',
   'Standard prototype assessment due date is June 30, 2026 for demonstration records. Taxpayers can use Quick Property Lookup or Citizen Login to verify dues and download SHA-256 stamped receipts.',
   '2026-05-15', '2026-06-30', NULL, 'DEMO_ANNOUNCEMENT'),
  ('NTC-2026-004', NULL, 'Maintenance',
   'XAMPP & Local Sandbox Gateway Verification Schedule',
   'DEMO/IT/2026/07',
   'Portal Infrastructure Team (Prototype)',
   'Online sandbox verification uses demo OTP 1234 and does not process live bank/UPI settlements. Staff counter receipts are verified via Cashier Reconciliation.',
   '2026-06-01', '2026-06-01', NULL, 'DEMO_ANNOUNCEMENT')
ON DUPLICATE KEY UPDATE title = VALUES(title);

INSERT INTO helpdesk_tickets (
  ticket_no, requester_name, requester_email, requester_phone, category, subject, description, status, staff_response
) VALUES (
  'TKT-2026-1001', 'Kiran Sharma (Demo)', 'kiran.demo@example.com', '9800112233',
  'Assessment Inquiry', 'How to check which methodology applies to my municipality?',
  'Looking for guidance on switching between UAV and Capital Value calculation rules.',
  'Resolved',
  'Select your State and Municipality in the top header and open the Tax Calculator or Property Tax tab to inspect the active methodology and version.'
) ON DUPLICATE KEY UPDATE subject = VALUES(subject);

INSERT INTO system_masters (master_type, master_code, master_label, config_json) VALUES
  ('assessment_year', 'AY-2026-27', '2026-27', '{"isDefault":true}'),
  ('assessment_year', 'AY-2025-26', '2025-26', '{"isDefault":false}'),
  ('property_category', 'Residential', 'Residential', '{"defaultTaxPct":20}'),
  ('property_category', 'Commercial', 'Commercial', '{"defaultTaxPct":25}'),
  ('property_category', 'Mixed Use', 'Mixed Use', '{"defaultTaxPct":22.5}'),
  ('property_category', 'Industrial', 'Industrial', '{"defaultTaxPct":25}'),
  ('exemption_category', 'None', 'None', '{"discountPct":0}'),
  ('exemption_category', 'Senior Citizen (5%)', 'Senior Citizen (5%)', '{"discountPct":5}'),
  ('exemption_category', 'Differently Abled (10%)', 'Differently Abled (10%)', '{"discountPct":10}'),
  ('exemption_category', 'Rainwater Harvesting (5%)', 'Rainwater Harvesting (5%)', '{"discountPct":5}')
ON DUPLICATE KEY UPDATE master_label = VALUES(master_label);
