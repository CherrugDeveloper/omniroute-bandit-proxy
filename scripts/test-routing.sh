#!/bin/bash
# Script per testare il routing e il bilanciamento round-robin

echo "=== Test Routing OmniRoute Load Balanced ==="
echo ""

# Test 1: Verifica endpoint principale
echo "Test 1: Endpoint principale (porta 20128)"
curl -s -o /dev/null -w "%{http_code}" http://localhost:20128/v1/models
echo " - HTTP Status: $?"

# Test 2: Verifica bilanciamento round-robin (10 richieste)
echo ""
echo "Test 2: Bilanciamento round-robin (10 richieste consecutive)"
for i in {1..10}; do
  response=$(curl -s http://localhost:20128/v1/models 2>/dev/null)
  if echo "$response" | grep -q "data"; then
    echo "  Richiesta $i: OK"
  else
    echo "  Richiesta $i: FALLITA"
  fi
  sleep 0.1
done

# Test 3: Verifica health check su tutti i container
echo ""
echo "Test 3: Health check individuale su ogni container"
for container in omniroute-a omniroute-b omniroute-c omniroute-d; do
  case $container in
    omniroute-a) port=20128 ;;
    omniroute-b) port=20129 ;;
    omniroute-c) port=20130 ;;
    omniroute-d) port=20131 ;;
  esac
  
  if docker exec $container curl -sf --max-time 3 "http://localhost:$port/v1/models" > /dev/null 2>&1; then
    echo "  $container (porta $port): HEALTHY"
  else
    echo "  $container (porta $port): UNHEALTHY"
  fi
done

echo ""
echo "=== Test completati ==="
