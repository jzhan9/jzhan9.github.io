/** Time-based sprint budget. The controller only advances it during active play. */
export class SprintStamina {
    constructor() {
        this.capacity=100;
        this.drainPerSecond=12.5;
        this.recoveryPerSecond=20;
        this.recoveryDelay=1;
        this.restartAt=30;
        this.reset();
    }
    reset() {this.value=this.capacity;this.exhausted=false;this.delay=0;}
    get canSprint() {return !this.exhausted && this.value>0;}
    fraction(deltaTime) {
        if(!this.canSprint || deltaTime<=0)return 0;
        return Math.min(1,this.value/(this.drainPerSecond*deltaTime));
    }
    update(deltaTime,{sprinting=false}={}) {
        const dt=Number.isFinite(deltaTime)?Math.max(0,deltaTime):0;
        if(!dt)return;
        if(sprinting) {
            this.value=Math.max(0,this.value-this.drainPerSecond*dt);
            if(this.value<1e-7){this.value=0;this.exhausted=true;}
            this.delay=this.recoveryDelay;
        } else {
            const recoverTime=Math.max(0,dt-this.delay);
            this.delay=Math.max(0,this.delay-dt);
            this.value=Math.min(this.capacity,this.value+this.recoveryPerSecond*recoverTime);
            if(this.value>=this.restartAt-1e-7)this.exhausted=false;
        }
    }
}
