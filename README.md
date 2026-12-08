# Digital House Tax System v3 — Municipal Property Assessment & Online Tax Portal

A government-style municipal property tax management portal prototype built with **HTML5, CSS3, Vanilla JavaScript, PHP PDO, and MySQL**.

> **Prototype Disclaimer:** Default tax rates, penalties, sandbox OTP (`1234`), and sample properties in this repository are configurable demonstration data and must not be treated as statutory municipal rates without official council approval.

## Project Structure (Separated Frontend & Backend)

```text
house tax/
├── index.html                        # Entry redirect to frontend/index.html
├── frontend/                         # All Client-Side UI Files
│   ├── index.html                    # Official Government Portal UI & Modals
│   ├── style.css                     # Navy/Government-Blue Theme, High-Contrast & Print CSS
│   ├── script.js                     # RBAC, Charts, Sorting, Pagination, Reports & Tax Logic
│   ├── translations.js               # English, Kannada (ಕನ್ನಡ) & Hindi (हिन्दी) Language Pack
│   └── config.js                     # API URL (../backend/api.php), Google Client ID & Sandbox OTP
├── backend/                          # All Server-Side PHP & MySQL Files
│   ├── api.php                       # PHP PDO + MySQL REST API (RBAC, Transactions, Audit)
│   ├── database/
│   │   ├── house_tax.sql             # Full v4 MySQL Schema & Demo Data
│   │   ├── migrate_v2_to_v3.sql      # Migration Script (v2 -> v3)
│   │   └── migrate_v3_to_v4.sql      # Non-Destructive Migration Script (v3 -> v4)
│   ├── uploads/.htaccess             # Blocks script execution in uploads
│   └── logs/.htaccess                # Protects server error logs
└── README.md                         # Setup, Migration & Role Guide
```

## Key Features

1. **5-Role Authentication & Password-First Security**:
   - Roles: `Super Administrator`, `Municipal Officer`, `Tax Inspector`, `Cashier`, `Citizen / Property Owner`.
   - First registered account becomes **Super Administrator**; every account must set and confirm a password (including Google Sign-In users) before accessing portal data.
   - Citizens can view and pay only their own authorized properties.
2. **Executive Municipal Dashboard**:
   - Total Registered Properties, Total Annual Tax Assessed, Total Tax Collected, Pending Tax Dues, Overdue Properties, Today's Collections, Monthly Collection Bar Chart, Ward-wise Collection, Residential vs Commercial stats, Recent Transactions, and Recent Registrations.
3. **Property Dossier & Document Management**:
   - Unique Property ID (`HTX-2026-...`), Ownership History, Assessment History, Document Upload (`uploads/`), Search & Multi-filter, Edit, and Authorized Deletion.
4. **Configurable Tax Engine**:
   - Super Admins & Municipal Officers can configure category rates, construction multipliers, floor factor, cesses, rebates, late penalty %/month, and due dates.
5. **Verified Sandbox Payment & Official Receipt**:
   - Property ID lookup, payment breakdown, mandatory sandbox OTP (`1234`) or authorized Cashier counter confirmation inside a database transaction, and printable/PDF Official Receipt.
6. **Grievances, Tax Correction Requests & Appeals**:
   - Application submission, tracking IDs (`APP-2026-...`), and officer review/resolution.
7. **Reports, Protected Audit Logs & Backup**:
   - Ward-wise, Monthly/Yearly, Pending Dues, Registration, and Category reports with CSV & PDF exports, append-only audit logs, and JSON Backup/Restore.
8. **Multilingual & Accessibility**:
   - Supports **English**, **ಕನ್ನಡ (Kannada)**, and **हिन्दी (Hindi)**, font size controls (`A- / A / A+`), and High-Contrast mode.

## How to Run Locally

### Option 1: Offline Browser Preview (Zero Setup)
1. Double-click **`frontend/index.html`** (or root **`index.html`**).
2. On first launch, create the **Super Administrator** account and set a password (minimum 6 characters).
3. Sign in with your username and password.
4. To test Citizen or Staff roles, create additional accounts or manage roles in **Admin & Backup**.

### Option 2: Full XAMPP + MySQL + PHP Setup (Recommended)
1. Install **XAMPP** and copy this entire `house tax` folder to `C:\xampp\htdocs\house-tax`.
2. Start **Apache** and **MySQL** in XAMPP Control Panel.
3. Open `http://localhost/phpmyadmin`:
   - **Fresh install:** Import `backend/database/house_tax.sql`.
   - **Upgrading from v3:** Import `backend/database/migrate_v3_to_v4.sql`.
4. Visit **`http://localhost/house-tax/frontend/`** (or **`http://localhost/house-tax/`**).
5. The status badge will show **`MySQL Database Connected`**.
