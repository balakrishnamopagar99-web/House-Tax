-- ============================================================================
-- Non-Destructive Migration Script: Digital House Tax System v3 -> v4
-- Compatible with MySQL 5.7+, MySQL 8.0+, and MariaDB (XAMPP phpMyAdmin)
-- Safe to run on an existing v3 database without deleting existing data.
-- ============================================================================

USE digital_house_tax;

-- 1. Wards & Inspector Ward Assignments
CREATE TABLE IF NOT EXISTS wards (
  id INT AUTO_INCREMENT PRIMARY KEY,
  ward_code VARCHAR(20) NOT NULL UNIQUE,
  ward_name VARCHAR(80) NOT NULL UNIQUE,
  zone VARCHAR(60) NOT NULL,
  ward_multiplier DECIMAL(5,2) NOT NULL DEFAULT 1.00,
  assigned_inspector_id INT DEFAULT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_wards_inspector FOREIGN KEY (assigned_inspector_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

INSERT INTO wards (ward_code, ward_name, zone, ward_multiplier)
VALUES
  ('W01', 'Ward 1 - Central', 'Central Zone', 1.00),
  ('W02', 'Ward 2 - North', 'North Zone', 1.00),
  ('W03', 'Ward 3 - South', 'South Zone', 1.00),
  ('W04', 'Ward 4 - East', 'East Zone', 1.00),
  ('W05', 'Ward 5 - West', 'West Zone', 1.00)
ON DUPLICATE KEY UPDATE zone = VALUES(zone);

-- 2. Property Inspections (Tax Inspector Workflow)
CREATE TABLE IF NOT EXISTS property_inspections (
  id INT AUTO_INCREMENT PRIMARY KEY,
  property_id INT NOT NULL,
  inspector_user_id INT DEFAULT NULL,
  inspector_username VARCHAR(80) NOT NULL,
  inspection_status ENUM('Scheduled', 'Verified', 'Discrepancy Found') NOT NULL DEFAULT 'Verified',
  recommended_area_sqft INT DEFAULT NULL,
  recommended_type VARCHAR(40) DEFAULT NULL,
  remarks TEXT NOT NULL,
  inspected_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_inspections_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE,
  CONSTRAINT fk_inspections_user FOREIGN KEY (inspector_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 3. Receipts Table (Dedicated Official Verification Identifier)
CREATE TABLE IF NOT EXISTS receipts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  receipt_no VARCHAR(40) NOT NULL UNIQUE,
  payment_id INT NOT NULL,
  property_id INT NOT NULL,
  verification_hash VARCHAR(64) NOT NULL,
  issued_to VARCHAR(120) NOT NULL,
  total_amount INT NOT NULL,
  issued_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_receipts_payment FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE CASCADE,
  CONSTRAINT fk_receipts_property FOREIGN KEY (property_id) REFERENCES properties(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- Backfill receipts for any existing verified payments
INSERT INTO receipts (receipt_no, payment_id, property_id, verification_hash, issued_to, total_amount, issued_at)
SELECT
  pay.receipt_no,
  pay.id,
  pay.property_id,
  SHA2(CONCAT(pay.receipt_no, '|', pay.transaction_id, '|', pay.amount), 256),
  prop.owner_name,
  pay.amount,
  pay.paid_at
FROM payments pay
INNER JOIN properties prop ON prop.id = pay.property_id
LEFT JOIN receipts r ON r.receipt_no = pay.receipt_no
WHERE r.id IS NULL;

-- 4. Payment Reconciliations (Cashier Workflow)
CREATE TABLE IF NOT EXISTS payment_reconciliations (
  id INT AUTO_INCREMENT PRIMARY KEY,
  payment_id INT NOT NULL UNIQUE,
  cashier_user_id INT DEFAULT NULL,
  cashier_username VARCHAR(80) NOT NULL,
  status ENUM('Pending', 'Reconciled', 'Discrepancy') NOT NULL DEFAULT 'Reconciled',
  remarks VARCHAR(255) DEFAULT NULL,
  reconciled_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_recon_payment FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE CASCADE,
  CONSTRAINT fk_recon_user FOREIGN KEY (cashier_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 5. Refund Requests Workflow
CREATE TABLE IF NOT EXISTS refund_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  refund_no VARCHAR(40) NOT NULL UNIQUE,
  payment_id INT NOT NULL,
  property_code VARCHAR(30) NOT NULL,
  requested_by_user_id INT DEFAULT NULL,
  amount INT NOT NULL,
  reason VARCHAR(255) NOT NULL,
  status ENUM('Submitted', 'Under Review', 'Approved', 'Rejected', 'Refunded') NOT NULL DEFAULT 'Submitted',
  officer_remarks VARCHAR(255) DEFAULT NULL,
  handled_by VARCHAR(80) DEFAULT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_refund_payment FOREIGN KEY (payment_id) REFERENCES payments(id) ON DELETE CASCADE,
  CONSTRAINT fk_refund_user FOREIGN KEY (requested_by_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB;

-- 6. Persistent Notifications Table
CREATE TABLE IF NOT EXISTS notifications (
  id INT AUTO_INCREMENT PRIMARY KEY,
  user_id INT DEFAULT NULL,
  role_target VARCHAR(40) DEFAULT NULL,
  property_code VARCHAR(30) DEFAULT NULL,
  category VARCHAR(60) NOT NULL,
  message VARCHAR(255) NOT NULL,
  is_read TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- 7. Login Attempt Rate Limiting Table
CREATE TABLE IF NOT EXISTS login_attempts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username_key VARCHAR(120) NOT NULL,
  ip_address VARCHAR(45) NOT NULL,
  failed_count INT NOT NULL DEFAULT 0,
  locked_until DATETIME DEFAULT NULL,
  last_attempt_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_login_attempt (username_key, ip_address)
) ENGINE=InnoDB;

-- 8. Expand grievances & properties workflow statuses non-destructively
ALTER TABLE grievances
  MODIFY COLUMN status ENUM('Submitted', 'Under Review', 'Approved', 'Rejected', 'Resolved') NOT NULL DEFAULT 'Submitted';

ALTER TABLE properties
  MODIFY COLUMN property_status ENUM('Active', 'Pending Verification', 'Under Appeal', 'Rejected', 'Archived') NOT NULL DEFAULT 'Active';

-- 9. Performance Indexes (MySQL 5.7 / 8.0 / MariaDB safe via INFORMATION_SCHEMA)
SET @sql_idx1 := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'properties' AND INDEX_NAME = 'idx_properties_ward') = 0,
  'CREATE INDEX idx_properties_ward ON properties(ward)',
  'SELECT 1'
);
PREPARE stmt1 FROM @sql_idx1; EXECUTE stmt1; DEALLOCATE PREPARE stmt1;

SET @sql_idx2 := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'properties' AND INDEX_NAME = 'idx_properties_status') = 0,
  'CREATE INDEX idx_properties_status ON properties(status)',
  'SELECT 1'
);
PREPARE stmt2 FROM @sql_idx2; EXECUTE stmt2; DEALLOCATE PREPARE stmt2;

SET @sql_idx3 := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payments' AND INDEX_NAME = 'idx_payments_paid_at') = 0,
  'CREATE INDEX idx_payments_paid_at ON payments(paid_at)',
  'SELECT 1'
);
PREPARE stmt3 FROM @sql_idx3; EXECUTE stmt3; DEALLOCATE PREPARE stmt3;

SET @sql_idx4 := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'grievances' AND INDEX_NAME = 'idx_grievances_prop_code') = 0,
  'CREATE INDEX idx_grievances_prop_code ON grievances(property_code)',
  'SELECT 1'
);
PREPARE stmt4 FROM @sql_idx4; EXECUTE stmt4; DEALLOCATE PREPARE stmt4;

SET @sql_idx5 := IF(
  (SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'audit_logs' AND INDEX_NAME = 'idx_audit_created_at') = 0,
  'CREATE INDEX idx_audit_created_at ON audit_logs(created_at)',
  'SELECT 1'
);
PREPARE stmt5 FROM @sql_idx5; EXECUTE stmt5; DEALLOCATE PREPARE stmt5;
