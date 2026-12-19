-- Used ONLY by manus-webdev-test --schema. Contains no factory data.
CREATE TABLE users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  openId VARCHAR(64) NOT NULL UNIQUE,
  name VARCHAR(255) NOT NULL,
  username VARCHAR(100) NOT NULL UNIQUE,
  email VARCHAR(320) NOT NULL,
  phone VARCHAR(20),
  position VARCHAR(255),
  department VARCHAR(100),
  password VARCHAR(255) NOT NULL,
  loginMethod VARCHAR(64),
  role ENUM('user','admin','manager','supervisor') NOT NULL DEFAULT 'user',
  isActive INT NOT NULL DEFAULT 0,
  allowedSections JSON,
  toolPermissions JSON,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  lastSignedIn TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE appSettings (
  id INT AUTO_INCREMENT PRIMARY KEY,
  `key` VARCHAR(100) NOT NULL UNIQUE,
  value TEXT NOT NULL,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);
-- Read-only legacy catalog fixture, never loaded into the factory database.
CREATE TABLE products (
  id INT AUTO_INCREMENT PRIMARY KEY,
  barcode VARCHAR(32) NOT NULL UNIQUE,
  name VARCHAR(255) NOT NULL,
  size VARCHAR(100),
  color VARCHAR(100),
  weightGrams DECIMAL(10,2) DEFAULT 0,
  yarnDetails JSON,
  imageUrl TEXT,
  attachments JSON,
  isActive INT NOT NULL DEFAULT 1,
  createdBy INT,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

-- Read-only legacy customer directory fixture, no real customer data.
CREATE TABLE customers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  customerCode VARCHAR(40) NOT NULL UNIQUE,
  customerType VARCHAR(20) NOT NULL DEFAULT 'institution',
  name VARCHAR(255) NOT NULL,
  assignedRepresentativeId INT,
  assignedRepresentativeName VARCHAR(255),
  sourceSellerName VARCHAR(255),
  sourceAccountCode VARCHAR(100),
  postalCode VARCHAR(30),
  buildingNumber VARCHAR(30),
  commercialRegister VARCHAR(100) NOT NULL,
  taxNumber VARCHAR(100),
  isTaxRegistered INT NOT NULL DEFAULT 0,
  municipalLicense VARCHAR(100),
  nationalAddress TEXT NOT NULL,
  city VARCHAR(100) NOT NULL,
  district VARCHAR(100) NOT NULL,
  street VARCHAR(150) NOT NULL,
  email VARCHAR(320) NOT NULL,
  ownerName VARCHAR(255) NOT NULL,
  ownerPhone VARCHAR(30) NOT NULL,
  contactName VARCHAR(255) NOT NULL,
  contactPhone VARCHAR(30) NOT NULL,
  contactEmail VARCHAR(320),
  attachments JSON NOT NULL,
  version INT NOT NULL DEFAULT 1,
  isActive INT NOT NULL DEFAULT 1,
  createdBy INT NOT NULL,
  updatedBy INT NOT NULL,
  createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);
