import express from "express"
import dotenv from "dotenv"
import cors from "cors";
import mysql from "mysql2/promise";

dotenv.config();

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME
});

export default pool;

const app = express();
app.use(express.json());//Convert into a JavaScript object
app.use(cors({
    origin: "http://localhost:8081",
    methods: ["GET", "POST", "PUT", "DELETE"],
    credentials: true
}))

app.post("/api/login", async (req, res) => {
  const { pwd, email } = req.body;
  try {
    // get the user row
    const sql = "SELECT id, full_name, email, phone, balance FROM users WHERE email = ? AND password = ?";
    const [rows] = await pool.query(sql, [email, pwd]);
  
    // no match
    if (rows.length === 0) {
      return res.status(401).json({ message: "Invalid credentials." });
    }

    // match found
    const user = rows[0];
    // send it to the app
    return res.status(200).json({
        id: user.id,
         name: user.full_name,
        email: user.email,
        phone: user.phone,
        balance: Number(user.balance), 
    });

  } catch (err) {
    console.log(err);
    return res.status(500).json({ message: "Server error" });
  }
});


app.post("/api/signup", async (req, res) => {
  const { pwd, name, email, phone } = req.body;
  try {
    
    const sql =
      "INSERT INTO users (email, full_name, phone, password, balance) VALUES (?,?,?,?,100)";
    const [result] = await pool.query(sql, [email, name, phone, pwd]);

    return res.status(200).json({
      id: result.insertId,
      name,
      email,
      phone,
      balance: 100,
    });
  } catch (err) {
  console.log(err);

  if (err.code === "ER_DUP_ENTRY") {
  if (err.sqlMessage.includes("unique_email")) {
    return res.status(409).json({ message: "Email already exists" });
  }
  if (err.sqlMessage.includes("unique_phone")) {
    return res.status(409).json({ message: "Phone already exists" });
  }
  return res.status(409).json({ message: "Duplicate entry" });
}

}
});


app.post("/api/transfer", async (req, res) => {
  const { fromId, toPhone, amount, note } = req.body;

  if (!fromId || !toPhone || !amount) {
    return res.status(400).json({ message: "Missing fields" });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();//all the sql queries must succeed

    //  sender
    const [senderRows] = await conn.query(
      "SELECT id, balance FROM users WHERE id = ?",
      [fromId]
    );
    if (senderRows.length === 0) {
      await conn.rollback();//ensures no accidental database changes
      return res.status(404).json({ message: "Sender not found" });
    }
    const sender = senderRows[0];

    //  receiver by PHONE
    const [receiverRows] = await conn.query(
      "SELECT id FROM users WHERE phone = ?",
      [toPhone]
    );
    if (receiverRows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ message: "Receiver not found" });
    }
    const receiver = receiverRows[0];

    //  balance check
    if (Number(sender.balance) < Number(amount)) {
      await conn.rollback();
      return res.status(400).json({ message: "Insufficient balance" });
    }

    // update balances
    await conn.query("UPDATE users SET balance = balance - ? WHERE id = ?", [
      amount,
      sender.id,
    ]);
    await conn.query("UPDATE users SET balance = balance + ? WHERE id = ?", [
      amount,
      receiver.id,
    ]);

    //  insert into YOUR table 
    await conn.query(
      "INSERT INTO transactions (from_user_id, to_user_id, amount, note, created_at) VALUES (?,?,?,?, NOW())",
      [sender.id, receiver.id, amount, note || null]
    );

    await conn.commit();
    return res.status(200).json({ message: "Transfer done" });
  } catch (err) {
    console.log("TRANSFER ERROR:", err);
    await conn.rollback();
    return res.status(500).json({ message: "Server error" });
  } finally {
    conn.release();//Returns the MySQL connection back to the pool
  }
});



app.get("/api/transactions/:userId", async (req, res) => {
  const userId = req.params.userId;
  try {
    const [rows] = await pool.query(
      `
      SELECT
        t.id,
        t.from_user_id,
        t.to_user_id,
        t.amount,
        t.status,
        t.note,
        t.created_at,
        us.full_name AS from_name,
        ur.full_name AS to_name
      FROM transactions t
      LEFT JOIN users us ON t.from_user_id = us.id
      LEFT JOIN users ur ON t.to_user_id = ur.id
      WHERE t.from_user_id = ? OR t.to_user_id = ?
      ORDER BY t.created_at DESC
      `,
      [userId, userId]
    );

    return res.status(200).json(rows);
  } catch (err) {
    console.log(err);
    return res.status(500).json({ message: "Server error" });
  }
});


app.post("/api/change-password", async (req, res) => {
  const { email, oldPassword, newPassword } = req.body;

  if (!email || !oldPassword || !newPassword) {
    return res.status(400).json({ message: "Missing required fields" });
  }

  try {
    //  Get the current user
    const [rows] = await pool.query(
      "SELECT id, password FROM users WHERE email = ?",
      [email]
    );

    if (rows.length === 0) {
      return res.status(404).json({ message: "User not found" });
    }

    const user = rows[0];

    // Verify old password
    if (user.password !== oldPassword) {
      return res.status(401).json({ message: "Old password is incorrect" });
    }

    // Check if new password is same as old
    if (oldPassword === newPassword) {
      return res.status(400).json({ message: "New password cannot be the same as the old one" });
    }

    // Update to new password
    await pool.query("UPDATE users SET password = ? WHERE email = ?", [
      newPassword,
      email,
    ]);

    return res.status(200).json({ message: "Password changed successfully" });
  } catch (err) {
    console.log("CHANGE PASSWORD ERROR:", err);
    return res.status(500).json({ message: "Server error" });
  }
});



app.put("/api/update-profile/:id", async (req, res) => {
  const userId = req.params.id;
  const { name, email, phone } = req.body;

  if (!name || !email || !phone) {
    return res.status(400).json({ message: "Missing fields" });
  }

  try {
    // check email not used by someone else
    const [emailRows] = await pool.query(
      "SELECT id FROM users WHERE email = ? AND id <> ?",
      [email, userId]
    );
    if (emailRows.length > 0) {
      return res.status(409).json({ message: "Email already exists" });
    }

    // check phone not used by someone else
    const [phoneRows] = await pool.query(
      "SELECT id FROM users WHERE phone = ? AND id <> ?",
      [phone, userId]
    );
    if (phoneRows.length > 0) {
      return res.status(409).json({ message: "Phone already exists" });
    }

    // update
    await pool.query(
      "UPDATE users SET full_name = ?, email = ?, phone = ? WHERE id = ?",
      [name, email, phone, userId]
    );

    return res.status(200).json({
      id: Number(userId),
      name,
      email,
      phone,
    });
  } catch (err) {
    console.log(err);
    return res.status(500).json({ message: "Server error" });
  }
});



app.delete("/api/users/:id", async (req, res) => {
  const userId = req.params.id;

  try {
    // delete this user's transactions first (both sent and received)
    await pool.query(
      "DELETE FROM transactions WHERE from_user_id = ? OR to_user_id = ?",
      [userId, userId]
    );

    // then delete the user
    const [result] = await pool.query("DELETE FROM users WHERE id = ?", [userId]);

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: "User not found" });
    }

    return res.status(200).json({ message: "Account deleted" });
  } catch (err) {
    console.log(err);
    return res.status(500).json({ message: "Server error" });
  }
});


app.post("/api/support", async (req, res) => {
  const { email, topic, message, userId } = req.body;

  if (!email || !message) {
    return res.status(400).json({ message: "Email and message are required" });
  }

  try {
  
    await pool.query(
      "INSERT INTO support_tickets (user_id, email, topic, message) VALUES (?,?,?,?)",
      [userId || null, email, topic || "other", message]
    );

    return res.status(200).json({ message: "Ticket created" });
  } catch (err) {
    console.log(err);
    return res.status(500).json({ message: "Server error" });
  }
});

// user A requests money FROM user B
app.post("/api/request-money", async (req, res) => {
  const { from_user_id, to, amount, note } = req.body;

  if (!from_user_id || !to || !amount) {
    return res.status(400).json({ message: "Missing fields" });
  }

  try {
    // find target user by phone or email
    const [target] = await pool.query(
      "SELECT id, full_name FROM users WHERE phone = ? OR email = ? LIMIT 1",
      [to, to]
    );

    if (target.length === 0) {
      return res.status(404).json({ message: "Receiver not found" });
    }

    const to_user_id = target[0].id;

    await pool.query(
      "INSERT INTO money_requests (from_user_id, to_user_id, amount, note) VALUES (?,?,?,?)",
      [from_user_id, to_user_id, amount, note || null]
    );

    return res.status(200).json({ message: "Request sent" });
  } catch (err) {
    console.log(err);
    return res.status(500).json({ message: "Server error" });
  }
});

// get requests FOR a user (notifications)
app.get("/api/money-requests/:userId", async (req, res) => {
  const userId = req.params.userId;
  try {
    const [rows] = await pool.query(
      `
      SELECT mr.id,
             mr.amount,
             mr.note,
             mr.created_at,
             u.full_name AS requester_name,
             u.phone AS requester_phone,
             u.email AS requester_email
      FROM money_requests mr
      LEFT JOIN users u ON mr.from_user_id = u.id
      WHERE mr.to_user_id = ?
      ORDER BY mr.created_at DESC
      `,
      [userId]
    );
    return res.status(200).json(rows);
  } catch (err) {
    console.log(err);
    return res.status(500).json({ message: "Server error" });
  }
});


app.delete("/api/money-requests/:id", async (req, res) => {
  const id = req.params.id;
  try {
    const [result] = await pool.query("DELETE FROM money_requests WHERE id = ?", [id]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ message: "Request not found" });
    }
    return res.status(200).json({ message: "Request deleted" });
  } catch (err) {
    console.log(err);
    return res.status(500).json({ message: "Server error" });
  }
});

app.post("/api/add-money", async (req, res) => {
  const { user_id, amount, method } = req.body;

  if (!user_id || !amount || Number(amount) <= 0) {
    return res.status(400).json({ message: "Invalid data" });
  }

  try {
    // 1) update balance
    await pool.query(
      "UPDATE users SET balance = balance + ? WHERE id = ?",
      [amount, user_id]
    );

    // 2) get updated user
    const [rows] = await pool.query(
      "SELECT id, full_name AS name, email, phone, balance FROM users WHERE id = ?",
      [user_id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ message: "User not found" });
    }

    const user = rows[0];

    // 3) create notification for this user
    // we'll store: user_id, type, title, message
    await pool.query(
      "INSERT INTO notifications (user_id, type, title, message) VALUES (?,?,?,?)",
      [
        user_id,
        "topup",
        "Balance topped up",
        `You added $${Number(amount).toFixed(2)} via ${method || "balance"}.`,
      ]
    );

    return res.status(200).json(user);
  } catch (err) {
    console.log(err);
    return res.status(500).json({ message: "Server error" });
  }
});



app.post("/api/password-reset", async (req, res) => {
  const { email, newPassword } = req.body;

  if (!email || !newPassword) {
    return res.status(400).json({ message: "Missing email or password" });
  }

  try {
    // check if user exists
    const [rows] = await pool.query(
      "SELECT id FROM users WHERE email = ?",
      [email]
    );

    if (rows.length === 0) {
      return res.status(404).json({ message: "No user with this email" });
    }

    // update password
    await pool.query(
      "UPDATE users SET password = ? WHERE email = ?",
      [newPassword, email]
    );

    return res.status(200).json({ message: "Password updated" });
  } catch (err) {
    console.log("PASSWORD RESET ERROR:", err);
    return res.status(500).json({ message: "Server error" });
  }
});

app.get("/api/notifications/:userId", async (req, res) => {
  const userId = req.params.userId;
  try {
    const [rows] = await pool.query(
      "SELECT id, type, title, message, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC",
      [userId]
    );
    return res.status(200).json(rows);
  } catch (err) {
    console.log(err);
    return res.status(500).json({ message: "Server error" });
  }
});



app.listen(3000, ()=>{
    console.log("Server running on port 3000");
})