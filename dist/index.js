import express, {} from 'express';
import cors from 'cors';
const app = express();
const PORT = process.env.PORT || 5000;
const allowedOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173'];
app.use(cors({
    origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) {
            callback(null, true);
            return;
        }
        callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
}));
app.options('*', cors());
app.use(express.json());
console.log("entering / route");
app.get('/', (req, res) => {
    res.json({ message: 'TypeScript backend server is running successfully!' });
});
app.listen(PORT, () => {
    console.log(`Server is operating live on: http://localhost:${PORT}`);
});
//# sourceMappingURL=index.js.map