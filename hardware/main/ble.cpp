#include "ble.h"
#include "config.h"
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>

static BLECharacteristic *statusChar = nullptr;
static bool connected = false;

class CmdCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *c) override {
    auto val = c->getValue();
    if (val.length() > 0) {
      uint8_t b = (uint8_t)val[0];
      if (b <= 2) modeSet((Mode)b, SRC_APP);
    }
  }
};

class ServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer *s) override {
    connected = true;
    Serial.println("App connected");
  }
  void onDisconnect(BLEServer *s) override {
    connected = false;
    Serial.println("App disconnected, advertising BLE again");
    s->startAdvertising();
  }
};

void bleInit() {
  BLEDevice::init(BLE_NAME);
  BLEServer *server = BLEDevice::createServer();
  server->setCallbacks(new ServerCallbacks());

  BLEService *svc = server->createService(SERVICE_UUID);

  BLECharacteristic *cmd =
      svc->createCharacteristic(CMD_UUID, BLECharacteristic::PROPERTY_WRITE);
  cmd->setCallbacks(new CmdCallbacks());

  statusChar = svc->createCharacteristic(
      STATUS_UUID, BLECharacteristic::PROPERTY_NOTIFY | BLECharacteristic::PROPERTY_READ);
  statusChar->addDescriptor(new BLE2902());

  svc->start();
  BLEAdvertising *adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(SERVICE_UUID);
  BLEDevice::startAdvertising();
}

bool bleIsConnected() {return connected;}

void bleSendStatus(Mode m, bool stealth, Source src, uint8_t seq, bool notify) {
  if (!statusChar) return;
  uint8_t pkt[4] = {(uint8_t)m, (uint8_t)stealth, (uint8_t)src, seq};
  statusChar->setValue(pkt, sizeof(pkt));
  if (notify && connected) statusChar->notify();
}