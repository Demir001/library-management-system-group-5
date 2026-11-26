-- ============================================================================
-- CMPE 341 — Analytical SQL Queries (Integrated into /api/reports/*)
-- ============================================================================

-- 1. Multi-Table Circulation Report (8-Table INNER JOIN)
SELECT 
    l.Loan_ID,
    m.First_Name || ' ' || m.Last_Name AS Member_Name,
    b.Title AS Book_Title,
    a.First_Name || ' ' || a.Last_Name AS Author_Name,
    p.Publisher_Name,
    p.Address AS Publisher_Location,
    e.First_Name || ' ' || e.Last_Name AS Processed_By,
    l.Borrow_Date,
    l.Due_Date,
    COALESCE(CAST(l.Return_Date AS VARCHAR), 'Not Returned Yet') AS Return_Status
FROM LOAN l
INNER JOIN MEMBER m ON l.Member_ID = m.Member_ID
INNER JOIN BOOK_COPY bc ON l.Copy_ID = bc.Copy_ID
INNER JOIN BOOK b ON bc.Book_ID = b.Book_ID
INNER JOIN BOOK_AUTHOR ba ON b.Book_ID = ba.Book_ID
INNER JOIN AUTHOR a ON ba.Author_ID = a.Author_ID
INNER JOIN PUBLISHER p ON b.Publisher_ID = p.Publisher_ID
INNER JOIN EMPLOYEE e ON l.Employee_ID = e.Employee_ID;

-- 2. Member Borrowing & Fine Aggregation (LEFT JOIN + GROUP BY + ORDER BY)
SELECT 
    m.Member_ID,
    m.First_Name || ' ' || m.Last_Name AS Member_Name,
    m.Email,
    m.Membership_Status,
    COUNT(l.Loan_ID) AS Total_Books_Borrowed,
    COALESCE(SUM(f.Fine_Amount), 0.00) AS Total_Fine_Amount
FROM MEMBER m
LEFT JOIN LOAN l ON m.Member_ID = l.Member_ID
LEFT JOIN FINE f ON l.Loan_ID = f.Loan_ID
GROUP BY 
    m.Member_ID, 
    m.First_Name, 
    m.Last_Name, 
    m.Email, 
    m.Membership_Status
ORDER BY 
    Total_Fine_Amount DESC, 
    Total_Books_Borrowed DESC, 
    Member_Name ASC;

-- 3. Above-Average Fine Members (Nested & Correlated Subqueries)
SELECT 
    m.Member_ID,
    m.First_Name || ' ' || m.Last_Name AS Member_Name,
    m.Email,
    m.Phone,
    (
        SELECT SUM(f2.Fine_Amount)
        FROM LOAN l2
        JOIN FINE f2 ON l2.Loan_ID = f2.Loan_ID
        WHERE l2.Member_ID = m.Member_ID
    ) AS Member_Total_Fine
FROM MEMBER m
WHERE m.Member_ID IN (
    SELECT l.Member_ID
    FROM LOAN l
    JOIN FINE f ON l.Loan_ID = f.Loan_ID
    WHERE f.Fine_Amount > (
        SELECT AVG(Fine_Amount) 
        FROM FINE
    )
);
