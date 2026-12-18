from routes.geocode_routes import geocode_bp
from routes.extract_routes import extract_bp
from routes.index_routes import index_bp
from routes.optimize_routes import optimize_bp

from dotenv import load_dotenv
from flask import Flask, g
from flask_cors import CORS
from secrets import token_urlsafe

# Load environment variables from .env
load_dotenv()

# Initialize Flask app
app = Flask(__name__)

# Configure CORS for security
CORS(app, origins=["http://localhost:5001", "http://127.0.0.1:5001"])


@app.before_request
def create_csp_nonce():
    g.csp_nonce = token_urlsafe(24)


# Add security headers
@app.after_request
def after_request(response):
    response.headers['X-Content-Type-Options'] = 'nosniff'
    response.headers['X-Frame-Options'] = 'DENY'
    response.headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains'
    response.headers['Content-Security-Policy'] = (
        "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; "
        f"script-src 'nonce-{g.csp_nonce}' 'strict-dynamic' 'self' https://maps.googleapis.com; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' data: https://fonts.gstatic.com https://maps.gstatic.com; "
        "img-src 'self' data: https://maps.gstatic.com https://maps.googleapis.com; "
        "connect-src 'self' https://maps.googleapis.com"
    )
    return response

# Import and register routes
app.register_blueprint(index_bp)
app.register_blueprint(extract_bp)
app.register_blueprint(geocode_bp)
app.register_blueprint(optimize_bp)

if __name__ == "__main__":
    app.run(debug=True, host="0.0.0.0", port=5001)
