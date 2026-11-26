CREATE TABLE PUBLISHER(
    Publisher_ID SERIAL PRIMARY KEY,
    Publisher_Name VARCHAR(100) NOT NULL,
    Address VARCHAR(150) NOT NULL,
    Contact_Email VARCHAR(150) NOT NULL
);

CREATE TABLE CATEGORY(
    Category_ID SERIAL PRIMARY KEY,
    Category_Name VARCHAR(50) NOT NULL,
    Description VARCHAR(100)
);

CREATE TABLE AUTHOR(
    Author_ID SERIAL PRIMARY KEY,
    First_Name VARCHAR(50) NOT NULL,
    Last_Name VARCHAR(100) NOT NULL,
    Nationality VARCHAR(50),
    Birth_Year INT
);

CREATE TABLE BOOK(
    Book_ID SERIAL PRIMARY KEY,
    Category_ID INT,
    Publisher_ID INT,
    Title VARCHAR(50) NOT NULL,
    Publication_Year INT,
    ISBN VARCHAR(100) UNIQUE,
    FOREIGN KEY (Category_ID) REFERENCES CATEGORY(Category_ID),
    FOREIGN KEY (Publisher_ID) REFERENCES PUBLISHER(Publisher_ID)
);

CREATE TABLE BOOK_COPY(
    Copy_ID SERIAL PRIMARY KEY,
    Book_ID INT,
    Barcode VARCHAR(100) UNIQUE,
    Copy_Status VARCHAR(100),
    FOREIGN KEY (Book_ID) REFERENCES BOOK(Book_ID)
);

CREATE TABLE BOOK_AUTHOR(
    Book_ID INT,
    Author_ID INT,
    PRIMARY KEY (Book_ID, Author_ID),
    FOREIGN KEY (Book_ID) REFERENCES BOOK(Book_ID),
    FOREIGN KEY (Author_ID) REFERENCES AUTHOR(Author_ID)
);

CREATE TABLE MEMBER(
    Member_ID SERIAL PRIMARY KEY,
    First_Name VARCHAR(50) NOT NULL,
    Last_Name VARCHAR(100) NOT NULL,
    Email VARCHAR(100) UNIQUE,
    hashed_password character varying(255) NOT NULL,
    Phone VARCHAR(20),
    Registration_Date DATE,
    Membership_Status VARCHAR(50)
);

CREATE TABLE EMPLOYEE(
    Employee_ID SERIAL PRIMARY KEY,
    First_Name VARCHAR(50) NOT NULL,
    Last_Name VARCHAR(100) NOT NULL,
    hashed_password character varying(255) NOT NULL,
    Position VARCHAR(50),
    Hire_Date DATE NOT NULL,
    Email VARCHAR(100) UNIQUE
);

CREATE TABLE LOAN(
    Loan_ID SERIAL PRIMARY KEY,
    Member_ID INT,
    Copy_ID INT,
    Employee_ID INT,
    Borrow_Date DATE,
    Due_Date DATE,
    Return_Date DATE,
    FOREIGN KEY (Member_ID) REFERENCES MEMBER(Member_ID),
    FOREIGN KEY (Copy_ID) REFERENCES BOOK_COPY(Copy_ID),
    FOREIGN KEY (Employee_ID) REFERENCES EMPLOYEE(Employee_ID)
);

CREATE TABLE FINE(
    Fine_ID SERIAL PRIMARY KEY,
    Loan_ID INT UNIQUE,
    Fine_Amount DECIMAL(10,2),
    Payment_Status VARCHAR(50),
    Payment_Date DATE,
    FOREIGN KEY (Loan_ID) REFERENCES LOAN(Loan_ID)
);

-- ============================================================================
-- SAMPLE DATA (INSERT STATEMENTS)
-- ============================================================================

INSERT INTO PUBLISHER (Publisher_Name, Address, Contact_Email) VALUES
('Batıkent Akademi Yayınları', 'Başkent Bulvarı No:142 Batıkent, Yenimahalle/Ankara', 'iletisim@batikentakademi.com.tr'),
('Kızılay Kültür Yayınları', 'Atatürk Bulvarı No:85 Kızılay, Çankaya/Ankara', 'info@kizilaykultur.com.tr'),
('ODTÜ Geliştirme Vakfı Yayıncılık', 'Üniversiteler Mah. Dumlupınar Bulvarı No:1 Çankaya/Ankara', 'yayin@odtugv.com.tr');

INSERT INTO CATEGORY (Category_Name, Description) VALUES
('İş Dünyası ve Satış', 'Satış stratejileri, pazarlama ve iş hayatı üzerine eserler'),
('Bilgisayar Bilimleri', 'Veritabanı, algoritma ve yazılım mühendisliği kitapları'),
('Çağdaş Türk Edebiyatı', 'Modern dönem Türk yazarlarının roman ve öyküleri');

INSERT INTO AUTHOR (First_Name, Last_Name, Nationality, Birth_Year) VALUES
('Emirhan Yiğit', 'Aydil', 'Türk', 1998),
('Abraham', 'Silberschatz', 'Amerikan', 1952),
('Ahmet Hamdi', 'Tanpınar', 'Türk', 1901);

INSERT INTO BOOK (Category_ID, Publisher_ID, Title, Publication_Year, ISBN) VALUES
(1, 1, 'Satış ve Yatış', 2025, '978-6057123456'),
(2, 3, 'Database System Concepts', 2019, '978-0078022159'),
(3, 2, 'Saatleri Ayarlama Enstitüsü', 2017, '978-9759955762');

INSERT INTO BOOK_COPY (Book_ID, Barcode, Copy_Status) VALUES
(1, 'ANK-BTK-101', 'Available'),
(2, 'ANK-BTK-102', 'Borrowed'),
(3, 'ANK-BTK-103', 'Available');

INSERT INTO BOOK_AUTHOR (Book_ID, Author_ID) VALUES
(1, 1),
(2, 2),
(3, 3);

-- Member accounts (test password for all sample members: member123)
INSERT INTO MEMBER (First_Name, Last_Name, Email, hashed_password, Phone, Registration_Date, Membership_Status) VALUES
('Demir', 'Özdemir', 'demir.ozdemir@ankara.edu.tr', '$2b$10$zLjQKxCdc2QReTg0ru2G3e905FKM1ybbyYt/2TpF/sQWlJEJwos2O', '05321110606', '2025-09-15', 'Active'),
('Altay', 'Alan', 'altay.alan@ankara.edu.tr', '$2b$10$as5o88O2ixTYlVxNjtoaxeeVQngEBFjMVUoyzdd5AQX.fJDQop9iy', '05332220606', '2025-10-02', 'Active'),
('Ceren Işıl', 'Ceylan', 'ceren.ceylan@ankara.edu.tr', '$2b$10$eD5/lBxh2ib03ONmQUYI9eYmZiJpIQo/qIcga400.fQAVpZ/m3k8W', '05343330606', '2025-10-18', 'Active'),
('Senanur Azra', 'Üstündağ', 'senanur.ustundag@ankara.edu.tr', '$2b$10$2rLH5MtqtitzVzWvCkXyuuHab9VmkZy9fW/288J1v7QLGIuRspc.W', '05354440606', '2025-11-05', 'Active');

-- Employee accounts (test password for all sample staff: admin123)
INSERT INTO EMPLOYEE (First_Name, Last_Name, hashed_password, Position, Hire_Date, Email) VALUES
('Bora', 'Kılıç', '$2b$10$UUqIgiOJQvJL3ROpf9D.7exhrLDE4njHfxmMvGv5kUDcx5CguwlvS', 'Batıkent Şube Sorumlusu', '2022-04-12', 'bora.kilic@ankarakutuphane.gov.tr'),
('Zeynep', 'Arslan', '$2b$10$KYHm7dXrutj9UhI4cxF36O14f8Q0jXZgmWqsViUlBtTQRC20I31HC', 'Kütüphane Görevlisi', '2023-08-21', 'zeynep.arslan@ankarakutuphane.gov.tr'),
('Mert', 'Yıldırım', '$2b$10$aQngMOGhMu2InZGvtK6Bfu6Z1TI8MEqEBUTgboA0Cq8BykJG7hlzG', 'Arşiv Uzmanı', '2021-11-03', 'mert.yildirim@ankarakutuphane.gov.tr');

INSERT INTO LOAN (Member_ID, Copy_ID, Employee_ID, Borrow_Date, Due_Date, Return_Date) VALUES
(1, 1, 1, '2026-10-01', '2026-10-15', '2026-10-12'),
(2, 2, 1, '2026-11-01', '2026-11-15', NULL),
(3, 3, 2, '2026-09-10', '2026-09-24', '2026-09-29'),
(1, 1, 1, '2026-10-01', '2026-10-15', '2026-10-12'),
(2, 2, 1, '2026-11-01', '2026-11-15', NULL),
(3, 3, 2, '2026-09-10', '2026-09-24', '2026-09-29');

INSERT INTO FINE (Loan_ID, Fine_Amount, Payment_Status, Payment_Date) VALUES
(1, 0.00, 'No Fine', NULL),
(2, 25.00, 'Unpaid', NULL),
(3, 25.00, 'Paid', '2026-09-29');
